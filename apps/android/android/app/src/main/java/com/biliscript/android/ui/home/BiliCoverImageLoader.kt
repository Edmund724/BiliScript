package com.biliscript.android.ui.home

import android.content.ComponentCallbacks2
import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.BILI_REFERER
import com.biliscript.android.BILI_USER_AGENT
import com.biliscript.android.Ipv4FirstDns
import com.biliscript.android.belongsTo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

internal object BiliCoverImageLoader {
    private const val MAX_MEMORY_CACHE_BYTES = 10 * 1024 * 1024
    private const val MAX_DISK_CACHE_BYTES = 20L * 1024L * 1024L
    private const val MAX_IMAGE_BYTES = 4 * 1024 * 1024
    private const val TARGET_MAX_EDGE_PX = 640
    private const val DISK_CACHE_DIR = "video-covers"
    private const val THUMB_SUFFIX = "@480w_270h_1c.webp"

    private data class CachedCover(
        val image: ImageBitmap,
        val byteCount: Int
    )

    private val memoryCache = object : LruCache<String, CachedCover>(MAX_MEMORY_CACHE_BYTES) {
        override fun sizeOf(key: String, value: CachedCover): Int = value.byteCount.coerceAtLeast(1)
    }

    private val diskLock = Any()
    private val inFlightLock = Any()
    private val inFlight = mutableMapOf<String, CompletableDeferred<ImageBitmap?>>()

    private val defaultClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .dns(Ipv4FirstDns(Dns.SYSTEM))
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    internal fun normalizeCoverUrl(rawUrl: String): HttpUrl? {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return null
        val candidate = when {
            trimmed.startsWith("//") -> "https:$trimmed"
            trimmed.startsWith("http://", ignoreCase = true) -> "https://${trimmed.substring(7)}"
            else -> trimmed
        }
        val parsed = candidate.toHttpUrlOrNull() ?: return null
        if (!parsed.isHttps || parsed.port != 443 || parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) {
            return null
        }
        if (!parsed.belongsTo("hdslb.com") && !parsed.belongsTo("bilibili.com")) return null
        return parsed
    }

    internal fun buildPreferredUrl(url: HttpUrl): HttpUrl {
        if (!url.belongsTo("hdslb.com") || url.encodedQuery != null) return url
        val path = url.encodedPath
        if (path.isBlank() || path.endsWith("/") || path.contains("@")) return url
        return url.newBuilder().encodedPath("$path$THUMB_SUFFIX").build()
    }

    fun peekMemory(rawUrl: String): ImageBitmap? {
        val canonical = normalizeCoverUrl(rawUrl)?.toString() ?: return null
        return memoryCache.get(canonical)?.image
    }

    suspend fun load(
        context: Context,
        rawUrl: String,
        client: OkHttpClient = defaultClient
    ): ImageBitmap? {
        val canonicalUrl = normalizeCoverUrl(rawUrl) ?: return null
        val cacheKey = canonicalUrl.toString()
        memoryCache.get(cacheKey)?.let { return it.image }

        var owner = false
        val deferred = synchronized(inFlightLock) {
            inFlight[cacheKey] ?: CompletableDeferred<ImageBitmap?>().also {
                inFlight[cacheKey] = it
                owner = true
            }
        }
        if (!owner) return deferred.await()

        return try {
            val loaded = withContext(Dispatchers.IO) {
                loadFromDiskOrNetwork(context.applicationContext, canonicalUrl, cacheKey, client)
            }
            deferred.complete(loaded)
            loaded
        } catch (cancelled: CancellationException) {
            deferred.cancel(cancelled)
            throw cancelled
        } catch (_: Throwable) {
            deferred.complete(null)
            null
        } finally {
            synchronized(inFlightLock) {
                if (inFlight[cacheKey] === deferred) inFlight.remove(cacheKey)
            }
        }
    }

    fun clearCache(context: Context) {
        memoryCache.evictAll()
        synchronized(diskLock) {
            val dir = File(context.applicationContext.cacheDir, DISK_CACHE_DIR)
            if (dir.isDirectory) {
                dir.listFiles()?.forEach { runCatching { it.delete() } }
            }
        }
    }

    fun onTrimMemory(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
            level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN
        ) {
            memoryCache.evictAll()
        }
    }

    private fun loadFromDiskOrNetwork(
        context: Context,
        canonicalUrl: HttpUrl,
        cacheKey: String,
        client: OkHttpClient
    ): ImageBitmap? {
        val cacheDir = File(context.cacheDir, DISK_CACHE_DIR)
        val diskFile = File(cacheDir, sha256Hex(cacheKey))

        val diskBytes = synchronized(diskLock) {
            if (diskFile.isFile && diskFile.length() in 1L..MAX_IMAGE_BYTES.toLong()) {
                diskFile.setLastModified(System.currentTimeMillis())
                runCatching { diskFile.readBytes() }.getOrNull()
            } else {
                null
            }
        }
        if (diskBytes != null) {
            decodeAndCache(cacheKey, diskBytes)?.let { return it }
            synchronized(diskLock) { runCatching { diskFile.delete() } }
        }

        val preferredUrl = buildPreferredUrl(canonicalUrl)
        val fetched = (fetchBytes(client, preferredUrl)
            ?: if (preferredUrl != canonicalUrl) fetchBytes(client, canonicalUrl) else null)
            ?: return null

        val decoded = decodeAndCache(cacheKey, fetched) ?: return null
        writeDiskCache(cacheDir, diskFile, fetched)
        return decoded
    }

    private fun fetchBytes(client: OkHttpClient, url: HttpUrl): ByteArray? {
        val request = Request.Builder()
            .url(url)
            .header("User-Agent", BILI_USER_AGENT)
            .header("Referer", BILI_REFERER)
            .get()
            .build()
        return runCatching {
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                val body = response.body ?: return@use null
                val declaredLength = body.contentLength()
                if (declaredLength > MAX_IMAGE_BYTES) return@use null
                val output = ByteArrayOutputStream(
                    if (declaredLength in 1..MAX_IMAGE_BYTES) declaredLength.toInt() else 32 * 1024
                )
                val buffer = ByteArray(16 * 1024)
                var total = 0
                body.byteStream().use { input ->
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        if (total > MAX_IMAGE_BYTES) return@use null
                        output.write(buffer, 0, read)
                    }
                }
                output.toByteArray().takeIf { it.isNotEmpty() }
            }
        }.getOrNull()
    }

    private fun decodeAndCache(cacheKey: String, bytes: ByteArray): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val width = bounds.outWidth
        val height = bounds.outHeight
        if (width <= 0 || height <= 0) return null

        var sampleSize = 1
        val maxDim = maxOf(width, height)
        while (maxDim / (sampleSize * 2) >= TARGET_MAX_EDGE_PX) {
            sampleSize *= 2
        }
        val decodeOptions = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOptions) ?: return null
        val image = bitmap.asImageBitmap()
        memoryCache.put(cacheKey, CachedCover(image = image, byteCount = bitmap.allocationByteCount))
        return image
    }

    private fun writeDiskCache(cacheDir: File, targetFile: File, bytes: ByteArray) {
        synchronized(diskLock) {
            if (!cacheDir.exists()) cacheDir.mkdirs()
            val tempFile = File(cacheDir, "${targetFile.name}.tmp")
            runCatching {
                tempFile.writeBytes(bytes)
                if (!tempFile.renameTo(targetFile)) {
                    targetFile.writeBytes(bytes)
                    tempFile.delete()
                }
                trimDiskCacheLocked(cacheDir)
            }.onFailure {
                runCatching { tempFile.delete() }
            }
        }
    }

    private fun trimDiskCacheLocked(cacheDir: File) {
        val files = cacheDir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") } ?: return
        var totalBytes = files.sumOf { it.length() }
        if (totalBytes <= MAX_DISK_CACHE_BYTES) return
        val oldestFirst = files.sortedBy { it.lastModified() }
        for (file in oldestFirst) {
            if (totalBytes <= MAX_DISK_CACHE_BYTES) break
            val size = file.length()
            if (file.delete()) totalBytes -= size
        }
    }

    private fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        return buildString(digest.size * 2) {
            for (byte in digest) {
                val unsigned = byte.toInt() and 0xff
                append(HEX_CHARS[unsigned ushr 4])
                append(HEX_CHARS[unsigned and 0x0f])
            }
        }
    }

    private val HEX_CHARS = charArrayOf(
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'
    )
}

@Composable
internal fun rememberBiliCoverBitmap(coverUrl: String): ImageBitmap? {
    val context = LocalContext.current
    var bitmap by remember(coverUrl) { mutableStateOf(BiliCoverImageLoader.peekMemory(coverUrl)) }
    LaunchedEffect(coverUrl) {
        if (coverUrl.isBlank()) {
            bitmap = null
            return@LaunchedEffect
        }
        val cached = BiliCoverImageLoader.peekMemory(coverUrl)
        if (cached != null) {
            bitmap = cached
            return@LaunchedEffect
        }
        bitmap = BiliCoverImageLoader.load(context, coverUrl)
    }
    return bitmap
}
