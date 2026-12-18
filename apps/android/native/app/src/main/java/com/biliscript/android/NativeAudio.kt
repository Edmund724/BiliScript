package com.biliscript.android

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.Closeable
import java.io.File
import java.io.IOException

@OptIn(ExperimentalUnsignedTypes::class)
internal class NativeAudio(private val cacheDir: File, private val http: NativeHttp) : Closeable {
    @Volatile private var closed = false
    @Volatile private var download: HttpExchange? = null
    private var decoder: AudioDecoder? = null

    // quickjs-kt 1.0.5 会保留异步返回的 PCM。异步解码让出任务线程，同步取走单块数据。
    private var pending: ByteArray? = null

    fun bind(js: QuickJs) = Companion.bind(js) { this }

    companion object {
        fun bind(js: QuickJs, current: () -> NativeAudio) {
            js.asyncFunction("__audioOpen") { args ->
                val audio = current()
                withContext(Dispatchers.IO) { audio.open(args.single() as String) }
            }
            js.asyncFunction("__audioRead") {
                val audio = current()
                audio.pending = withContext(Dispatchers.IO) { audio.read() }
            }
            js.function("__audioTake") {
                val audio = current()
                checkNotNull(audio.pending).also { audio.pending = null }.asUByteArray()
            }
            js.function("__audioClose") { current().close() }
        }
    }

    private fun checkActive() = check(!closed) { "音轨读取已取消" }

    @Synchronized
    private fun open(json: String) {
        checkActive()
        check(decoder == null) { "音轨已打开" }
        val urls = JSONArray(json)
        val file = File.createTempFile("biliscript-audio-", ".m4s", cacheDir)
        try {
            for (index in 0 until urls.length()) {
                val exchange = HttpExchange()
                download = exchange
                try {
                    exchange.use {
                        checkActive()
                        fetch(it, urls.getString(index), file)
                    }
                    checkActive()
                    decoder = AudioDecoder(file)
                    return
                } catch (_: Exception) {
                    checkActive()
                } finally {
                    download = null
                }
            }
            throw IOException("无法下载或打开视频音轨，请检查网络并重新获取视频")
        } finally {
            // MediaExtractor 已持有自己的文件描述符，转写期间无需保留缓存路径。
            file.delete()
        }
    }

    private fun fetch(exchange: HttpExchange, url: String, file: File) {
        http.openAudio(exchange, url).use { response ->
            if (response.code != 200) throw IOException()
            val body = checkNotNull(response.body)
            val expected = response.header("Content-Length")?.toLong() ?: body.contentLength()
            val written = file.outputStream().use { body.byteStream().copyTo(it) }
            if (written == 0L || (expected >= 0 && written != expected)) throw IOException()
        }
    }

    @Synchronized
    private fun read(): ByteArray {
        checkActive()
        return try {
            checkNotNull(decoder).read(::checkActive)
        } catch (_: Exception) {
            close()
            throw IOException("视频音轨解码失败，请重新获取视频后重试")
        }
    }

    override fun close() {
        closed = true
        download?.close()
        synchronized(this) {
            val current = decoder
            decoder = null
            current?.close()
        }
    }
}
