package com.biliscript.android

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject

internal class NativeOcr(private val directory: File, private val http: NativeHttp) : Closeable {
    private val download = HttpExchange()
    @Volatile private var source: ProgressiveMediaSource? = null
    private var engine: OcrEngine? = null
    private var scanner: OcrScanner? = null
    private var pending: String? = null

    companion object {
        fun bind(js: QuickJs, current: () -> NativeOcr) {
            js.asyncFunction("__ocrPrepare") { args ->
                val ocr = current()
                withContext(Dispatchers.IO) { ocr.prepare(JSONArray(args.single() as String)) }
            }
            js.asyncFunction("__ocrOpen") { args ->
                val ocr = current()
                withContext(Dispatchers.IO) { ocr.open(JSONArray(args.single() as String)) }
            }
            js.asyncFunction("__ocrRead") {
                val ocr = current()
                withContext(Dispatchers.Default) { ocr.read() }
            }
            // 异步绑定会保留返回值，批次在同步调用中取走。
            js.function("__ocrTake") {
                val ocr = current()
                checkNotNull(ocr.pending).also { ocr.pending = null }
            }
        }
    }

    private fun checkActive() = check(!download.cancelled)

    private fun matches(file: File, spec: JSONObject): Boolean {
        if (!file.isFile || file.length() != spec.getLong("bytes")) return false
        val hash = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(32 * 1024)
            while (true) {
                checkActive()
                val n = input.read(buffer)
                if (n < 0) break
                hash.update(buffer, 0, n)
            }
        }
        return hash.digest().toHexString() == spec.getString("sha256")
    }

    private fun fetch(url: String, file: File, bytes: Long) {
        var target = url.toHttpUrl()
        repeat(10) {
            checkActive()
            require(target.username.isEmpty() && target.password.isEmpty() &&
                (target.belongsTo("modelscope.cn") || target.belongsTo("hf-mirror.com") ||
                    target.belongsTo("huggingface.co") || target.belongsTo("hf.co")))
            http.openModel(download, target.toString()).use { response ->
                if (response.isRedirect) {
                    target = checkNotNull(target.resolve(checkNotNull(response.header("Location"))))
                    return@repeat
                }
                require(response.code == 200)
                val body = checkNotNull(response.body)
                require(body.contentLength() == -1L || body.contentLength() == bytes)
                file.outputStream().use { output ->
                    val input = body.byteStream()
                    val buffer = ByteArray(32 * 1024)
                    var left = bytes
                    while (left > 0) {
                        checkActive()
                        val n = input.read(buffer)
                        require(n > 0 && n <= left)
                        output.write(buffer, 0, n)
                        left -= n
                    }
                    require(input.read() == -1)
                }
                return
            }
        }
        throw IOException()
    }

    @Synchronized
    private fun prepare(files: JSONArray) {
        checkActive()
        check(directory.mkdirs() || directory.isDirectory)
        for (i in 0 until files.length()) {
            val spec = files.getJSONObject(i)
            val target = directory.resolve(spec.getString("name"))
            require(target.parentFile == directory)
            if (matches(target, spec)) continue
            val paths = spec.getJSONObject("remotePath")
            val urls = listOf(
                "https://www.modelscope.cn/models/PaddlePaddle/" + paths.getString("modelscope"),
                "https://hf-mirror.com/PaddlePaddle/" + paths.getString("hf-mirror") + "?download=true",
                "https://huggingface.co/PaddlePaddle/" + paths.getString("huggingface") + "?download=true"
            )
            val temp = File.createTempFile("ocr-", ".part", directory)
            try {
                val verified = urls.any { url ->
                    checkActive()
                    try {
                        fetch(url, temp, spec.getLong("bytes"))
                        matches(temp, spec)
                    } catch (_: Exception) {
                        checkActive()
                        false
                    }
                }
                check(verified && temp.renameTo(target))
            } finally {
                temp.delete()
            }
        }
        checkActive()
        engine = OcrEngine(directory, ::checkActive)
    }

    @Synchronized
    private fun open(urls: JSONArray) {
        for (i in 0 until urls.length()) {
            checkActive()
            val media = ProgressiveMediaSource(http, urls.getString(i))
            source = media
            try {
                scanner = OcrScanner(checkNotNull(engine), media, ::checkActive)
                return
            } catch (_: Exception) {
                media.close()
                source = null
                checkActive()
            }
        }
        throw IOException()
    }

    @Synchronized
    private fun read() {
        checkActive()
        pending = checkNotNull(scanner).next()
    }

    override fun close() {
        download.close()
        source?.close()
        synchronized(this) {
            val current = scanner
            scanner = null
            val model = engine
            engine = null
            pending = null
            try {
                current?.close()
            } finally {
                model?.close()
            }
        }
    }
}
