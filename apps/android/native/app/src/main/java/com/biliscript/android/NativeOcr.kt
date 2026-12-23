package com.biliscript.android

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.io.Closeable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal class NativeOcr(
    private val models: OcrModelManager,
    private val http: NativeHttp
) : Closeable {
    @Volatile private var closed = false
    private var holdingModel = false
    @Volatile private var source: ProgressiveMediaSource? = null
    private var engine: OcrEngine? = null
    private var scanner: OcrScanner? = null
    private var pending: String? = null

    companion object {
        fun bind(js: QuickJs, current: () -> NativeOcr) {
            js.asyncFunction("__ocrPrepare") { args ->
                val ocr = current()
                withContext(Dispatchers.IO) { ocr.prepare(JSONObject(args.single() as String)) }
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

    private fun checkActive() {
        if (closed) throw java.io.IOException("画面识别已取消。")
    }

    private suspend fun prepare(spec: JSONObject) {
        checkActive()
        val directory = models.acquire(spec)
        synchronized(this) { holdingModel = true }
        try {
            checkActive()
            engine = OcrEngine(directory, ::checkActive)
        } catch (error: Throwable) {
            synchronized(this) {
                if (holdingModel) {
                    holdingModel = false
                    models.release()
                }
            }
            throw error
        }
    }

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
        throw java.io.IOException()
    }

    private fun read() {
        checkActive()
        pending = checkNotNull(scanner).next()
    }

    override fun close() {
        closed = true
        source?.close()
        source = null
        synchronized(this) {
            val current = scanner
            scanner = null
            val model = engine
            engine = null
            pending = null
            try {
                current?.close()
            } finally {
                try {
                    model?.close()
                } finally {
                    if (holdingModel) {
                        holdingModel = false
                        models.release()
                    }
                }
            }
        }
    }
}
