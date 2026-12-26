package com.biliscript.android

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.android.ui.theme.miSansReadingFamily
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.zip.Inflater
import java.util.zip.InflaterInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

internal class ReadingFontPackage(json: JSONObject) {
    val sample = json.getString("sample")
    val licenseUrl = json.getString("licenseUrl")
    val compressedBytes = json.getLong("compressedBytes")
    private val url = json.getString("url")
    private val archiveBytes = json.getLong("archiveBytes")
    private val offset = json.getLong("offset")
    private val bytes = json.getLong("bytes")
    private val sha256 = json.getString("sha256")

    fun verify(file: File) {
        if (file.length() != bytes) throw IOException("MiSans 文件大小不符")
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        if (digest.digest().toHexString() != sha256) {
            throw IOException("MiSans 文件校验失败")
        }
    }

    fun download(client: OkHttpClient, target: File, progress: (Int) -> Unit) {
        val range = "$offset-${offset + compressedBytes - 1}"
        val request = Request.Builder()
            .url(url)
            .header("Range", "bytes=$range")
            .header("Accept-Encoding", "identity")
            .build()
        val restrictedClient = client.newIpv4FirstBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(3, TimeUnit.MINUTES)
            .build()
        restrictedClient.newCall(request).execute().use { response ->
            if (response.code != 206 ||
                response.header("Content-Range") != "bytes $range/$archiveBytes" ||
                response.body.contentLength() != compressedBytes
            ) throw IOException("小米字体包未返回指定分段")
            unpack(response.body.byteStream(), target, progress)
        }
        verify(target)
    }

    private fun unpack(compressed: InputStream, target: File, progress: (Int) -> Unit) {
        val inflater = Inflater(true)
        try {
            val input = InflaterInputStream(compressed, inflater, 32 * 1024)
            target.outputStream().use { output ->
                val buffer = ByteArray(32 * 1024)
                var written = 0L
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    written += n
                    if (written > bytes) throw IOException("MiSans 解压超出预期大小")
                    output.write(buffer, 0, n)
                    progress((inflater.bytesRead * 100 / compressedBytes).toInt())
                }
            }
            if (!inflater.finished() || inflater.bytesRead != compressedBytes) {
                throw IOException("MiSans 压缩数据不完整")
            }
        } finally {
            inflater.end()
        }
    }
}

internal class ReadingFontStore(
    directory: File,
    readPackage: () -> ReadingFontPackage,
    private val client: () -> OkHttpClient = { sharedHttpClient }
) {
    constructor(context: Context) : this(context.noBackupFilesDir, {
        val text = context.assets.open("reading-font/reading-font.json").bufferedReader().use { it.readText() }
        ReadingFontPackage(JSONObject(text))
    })

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val file = File(directory, "MiSansVF.ttf")
    private val inactive = File(directory, "${file.name}.disabled")
    private val partial = File(directory, "${file.name}.part")

    val source by lazy(readPackage)
    var activeFamily by mutableStateOf<FontFamily?>(null)
        private set
    var installed by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var progress by mutableStateOf<Int?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    init {
        change("本机 MiSans 文件不可用，请重新下载。") {
            partial.delete()
            if (!file.isFile) return@change null
            source.verify(file)
            miSansReadingFamily(file)
        }
    }

    fun useMiSans() {
        if (!installed || activeFamily != null) return
        change("无法启用 MiSans，请删除字体后重新下载。") {
            source.verify(inactive)
            val family = miSansReadingFamily(inactive)
            Files.move(inactive.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
            family
        }
    }

    fun useSystem() {
        if (activeFamily == null) return
        change("无法切换到系统字体，请稍后重试。") {
            Files.move(file.toPath(), inactive.toPath(), StandardCopyOption.ATOMIC_MOVE)
            null
        }
    }

    fun download() {
        if (installed || busy) return
        progress = 0
        change("MiSans 下载或校验失败，请检查网络和可用空间后重试。") {
            try {
                source.download(client(), partial) { progress = it }
                val family = miSansReadingFamily(partial)
                Files.move(partial.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
                family
            } finally {
                partial.delete()
            }
        }
    }

    fun delete() {
        change("无法删除 MiSans，请稍后重试。") {
            Files.deleteIfExists(file.toPath())
            Files.deleteIfExists(inactive.toPath())
            null
        }
    }

    private fun change(message: String, action: () -> FontFamily?) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val (family, available) = withContext(Dispatchers.IO) {
                    val next = action()
                    next to (next != null || inactive.isFile)
                }
                activeFamily = family
                installed = available
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = message
            } finally {
                busy = false
                progress = null
            }
        }
    }
}
