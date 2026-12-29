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
import com.biliscript.android.appBiliRequests
import com.biliscript.android.belongsTo
import com.biliscript.android.newIpv4FirstBuilder
import com.biliscript.android.sharedHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import okhttp3.CookieJar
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
    private val articleImageHost = Regex("""[a-z0-9-]+\.(?:hdslb|biliimg)\.com""")

    private data class CachedCover(
        val image: ImageBitmap,
        val byteCount: Int
    )

    private val memoryCache = object : LruCache<String, CachedCover>(MAX_MEMORY_CACHE_BYTES) {
        override fun sizeOf(key: String, value: CachedCover): Int = value.byteCount.coerceAtLeast(1)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(3))
    private val diskLock = Any()
    private var diskBytes: Long? = null
    private val inFlightLock = Any()
    private val inFlight = mutableMapOf<String, Deferred<ImageBitmap?>>()
    private val pendingWrites = mutableMapOf<String, Job>()
    private var generation = 0L

    private val defaultClient: OkHttpClient by lazy {
        sharedHttpClient.newIpv4FirstBuilder()
            .addInterceptor(appBiliRequests)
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

    private fun imageUrl(rawUrl: String, article: Boolean): HttpUrl? {
        if (!article) return normalizeCoverUrl(rawUrl)
        return rawUrl.toHttpUrlOrNull()?.takeIf {
            it.isHttps && it.port == 443 && it.username.isEmpty() && it.password.isEmpty() &&
                articleImageHost.matches(it.host)
        }
    }

    private fun buildPreferredUrl(url: HttpUrl, article: Boolean): HttpUrl {
        if ((!article && !url.belongsTo("hdslb.com")) || url.encodedQuery != null) return url
        val path = url.encodedPath
        if (path.isBlank() || path.endsWith("/") || path.contains("@") || path.startsWith("/bfs/face/")) return url
        val suffix = if (article) "@${TARGET_MAX_EDGE_PX}w.webp" else THUMB_SUFFIX
        return url.newBuilder().encodedPath("$path$suffix").build()
    }

    private fun cacheKey(url: HttpUrl, article: Boolean) = if (article) "article:$url" else url.toString()

    fun peekMemory(rawUrl: String, article: Boolean = false): ImageBitmap? {
        val url = imageUrl(rawUrl, article) ?: return null
        return memoryCache.get(cacheKey(url, article))?.image
    }

    suspend fun load(
        context: Context,
        rawUrl: String,
        client: OkHttpClient = defaultClient,
        article: Boolean = false
    ): ImageBitmap? {
        val canonicalUrl = imageUrl(rawUrl, article) ?: return null
        val cacheKey = cacheKey(canonicalUrl, article)
        val app = context.applicationContext
        val deferred = synchronized(inFlightLock) {
            memoryCache.get(cacheKey)?.let { return it.image }
            inFlight.getOrPut(cacheKey) {
                val epoch = generation
                val pending = pendingWrites[cacheKey]
                scope.async {
                    try {
                        pending?.join()
                        runCatching { loadFromDiskOrNetwork(app, canonicalUrl, cacheKey, client, epoch, article) }.getOrNull()
                    } finally {
                        forget(inFlight, cacheKey, epoch)
                    }
                }
            }
        }
        return deferred.await()
    }

    private fun forget(tasks: MutableMap<String, out Job>, key: String, epoch: Long) {
        synchronized(inFlightLock) {
            if (generation == epoch) tasks.remove(key)
        }
    }

    fun clearCache(context: Context) {
        synchronized(diskLock) {
            synchronized(inFlightLock) {
                generation++
                inFlight.clear()
                pendingWrites.clear()
                memoryCache.evictAll()
            }
            diskBytes = null
            val dir = File(context.applicationContext.cacheDir, DISK_CACHE_DIR)
            if (dir.isDirectory) {
                dir.listFiles()?.forEach { file ->
                    val _ = runCatching { file.delete() }
                }
            }
        }
    }

    fun onTrimMemory(level: Int) {
        // Android 10–13 仍会在前台低内存时通知应用，阈值低于 UI_HIDDEN。
        @Suppress("DEPRECATION")
        val runningLow = ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
        if (level >= runningLow) {
            memoryCache.evictAll()
        }
    }

    private fun loadFromDiskOrNetwork(
        context: Context,
        canonicalUrl: HttpUrl,
        cacheKey: String,
        client: OkHttpClient,
        epoch: Long,
        article: Boolean
    ): ImageBitmap? {
        val cacheDir = File(context.cacheDir, DISK_CACHE_DIR)
        val diskFile = File(cacheDir, sha256Hex(cacheKey))

        val bytes = synchronized(diskLock) {
            if (generation != epoch) return null
            if (diskFile.isFile && diskFile.length() in 1L..MAX_IMAGE_BYTES.toLong()) {
                diskFile.setLastModified(System.currentTimeMillis())
                runCatching { diskFile.readBytes() }.getOrNull()
            } else {
                null
            }
        }
        val cached = bytes?.let(::decode)
        if (bytes != null && cached == null) {
            synchronized(diskLock) {
                if (generation != epoch) return null
                if (diskFile.delete()) diskBytes = diskBytes?.minus(bytes.size)
            }
        }
        val fetched = if (cached == null) {
            val preferred = buildPreferredUrl(canonicalUrl, article)
            fetchBytes(client, preferred)
                ?: if (preferred != canonicalUrl) fetchBytes(client, canonicalUrl) else null
        } else null
        val cover = cached ?: fetched?.let(::decode) ?: return null
        synchronized(inFlightLock) {
            if (generation != epoch) return cover.image
            memoryCache.put(cacheKey, cover)
            if (fetched != null) {
                pendingWrites[cacheKey] = scope.launch {
                    try {
                        synchronized(diskLock) {
                            if (generation == epoch) writeDiskCache(cacheDir, diskFile, fetched)
                        }
                    } finally {
                        forget(pendingWrites, cacheKey, epoch)
                    }
                }
            }
        }
        return cover.image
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
                val body = response.body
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

    private fun decode(bytes: ByteArray): CachedCover? {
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
        return CachedCover(bitmap.asImageBitmap(), bitmap.allocationByteCount)
    }

    private fun writeDiskCache(cacheDir: File, targetFile: File, bytes: ByteArray) {
        val tempFile = File(cacheDir, "${targetFile.name}.tmp")
        runCatching {
            if (!cacheDir.exists()) cacheDir.mkdirs()
            val previous = targetFile.length()
            tempFile.writeBytes(bytes)
            if (!tempFile.renameTo(targetFile)) {
                targetFile.writeBytes(bytes)
                tempFile.delete()
            }
            diskBytes = diskBytes?.let { it - previous + bytes.size }
            if ((diskBytes ?: Long.MAX_VALUE) > MAX_DISK_CACHE_BYTES) trimDiskCacheLocked(cacheDir)
        }.onFailure {
            diskBytes = null
            val _ = runCatching { tempFile.delete() }
        }
    }

    private fun trimDiskCacheLocked(cacheDir: File) {
        val files = cacheDir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") } ?: return
        var totalBytes = files.sumOf { it.length() }
        if (totalBytes > MAX_DISK_CACHE_BYTES) {
            for (file in files.sortedBy { it.lastModified() }) {
                if (totalBytes <= MAX_DISK_CACHE_BYTES * 9 / 10) break
                val size = file.length()
                if (file.delete()) totalBytes -= size
            }
        }
        diskBytes = totalBytes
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
internal fun rememberBiliCoverBitmap(coverUrl: String, article: Boolean = false): ImageBitmap? {
    val context = LocalContext.current
    var bitmap by remember(coverUrl, article) {
        mutableStateOf(BiliCoverImageLoader.peekMemory(coverUrl, article))
    }
    LaunchedEffect(coverUrl, article) {
        bitmap = BiliCoverImageLoader.load(context, coverUrl, article = article)
    }
    return bitmap
}
