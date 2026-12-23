@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dokar.quickjs.binding.function
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

private fun now() = SystemClock.elapsedRealtimeNanos() / 1e6

private fun memory(): JSONObject {
    val status = File("/proc/self/status").readLines()
    fun kb(key: String) = status.first { it.startsWith("$key:") }.substringAfter(':').trim().substringBefore(' ').toLong()
    return JSONObject().put("pssKiB", Debug.getPss()).put("rssKiB", kb("VmRSS")).put("highWaterKiB", kb("VmHWM"))
}

private class Recognizer(
    private val env: OrtEnvironment,
    private val session: OrtSession,
    private val features: SenseVoiceFeatures,
    reuse: Boolean
) {
    var timings = JSONArray()
    private val vocab = 25055
    private val row = FloatArray(vocab)
    // 15 秒的上限对应 250 个声学帧，另有 4 个提示帧。
    private val buffer = if (reuse) ByteBuffer.allocateDirect(254 * vocab * 4)
        .order(ByteOrder.nativeOrder()).asFloatBuffer() else null

    fun recognize(pcm: ByteArray): String {
        val begin = now()
        val data = features.extract(ByteBuffer.wrap(pcm).order(ByteOrder.nativeOrder()).asFloatBuffer())
        val frames = data.size / 560
        val frontend = now()
        val featuresBytes = ByteBuffer.allocateDirect(data.size * 4).order(ByteOrder.nativeOrder())
        featuresBytes.asFloatBuffer().put(data)
        val checkStart = now()
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(featuresBytes.duplicate())
        val hash = digest.digest().toByteString().hex()
        val checkMs = now() - checkStart
        val inputs = mutableMapOf<String, OnnxTensor>()
        var pinned: OnnxTensor? = null
        try {
            inputs["speech"] = OnnxTensor.createTensor(env, featuresBytes.asFloatBuffer(), longArrayOf(1, frames.toLong(), 560))
            inputs["speech_lengths"] = OnnxTensor.createTensor(env, intArrayOf(frames))
            inputs["language"] = OnnxTensor.createTensor(env, intArrayOf(0))
            inputs["textnorm"] = OnnxTensor.createTensor(env, intArrayOf(14))
            val output = if (buffer == null) session.run(inputs) else {
                val length = frames + 4
                buffer.clear().limit(length * vocab)
                val tensor = OnnxTensor.createTensor(env, buffer, longArrayOf(1, length.toLong(), vocab.toLong()))
                pinned = tensor
                session.run(inputs, setOf("encoder_out_lens"), mapOf("ctc_logits" to tensor))
            }
            output.use { result ->
                val inference = now()
                val logits = result.get("ctc_logits").get() as OnnxTensor
                val length = (result.get("encoder_out_lens").get() as OnnxTensor).intBuffer.get()
                val shape = logits.info.shape
                require(shape.contentEquals(longArrayOf(1, length.toLong(), vocab.toLong())))
                val scores = buffer ?: logits.floatBuffer
                val ids = IntArray(length) {
                    scores.get(row)
                    var best = 0
                    for (i in 1 until row.size) if (row[i] > row[best]) best = i
                    best
                }
                val encoded = JSONArray(ids).toString()
                timings.put(JSONObject().put("featuresMs", frontend - begin).put("runMs", inference - frontend - checkMs)
                    .put("argmaxMs", now() - inference).put("frames", length)
                    .put("featureHash", hash).put("hashMs", checkMs))
                return encoded
            }
        } finally {
            pinned?.close()
            inputs.values.forEach { it.close() }
        }
    }
}

@RunWith(AndroidJUnit4::class)
class NativeSenseVoiceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val assets = instrumentation.context.assets
    private val context = instrumentation.targetContext
    private fun read(name: String) = assets.open(name).bufferedReader().use { it.readText() }
    private fun report(data: JSONObject) {
        instrumentation.sendStatus(2, Bundle().apply { putString("asrEval", data.toString()) })
    }

    private suspend fun evaluate(engine: Recognizer, groups: JSONObject) {
        var pcm = ByteArray(0)
        val runtime = CoreRuntime(context) {
            function("__asrTokens") { read("tokens.json") }
            function("__asrPcm") { pcm.asUByteArray() }
            function("__asrNative") { args -> engine.recognize((args.single() as UByteArray).asByteArray()) }
        }
        try {
            val script = read("evaluate.js")
            runtime.evaluate("(() => { $script\nreturn 'initialized' })()")
            for (mode in listOf("warmup", "single", "continuous")) {
                val sizes = if (mode == "warmup") JSONArray().put(groups.getJSONArray("single").getInt(0))
                    else groups.getJSONArray(mode)
                assets.open("speech.pcm").buffered().use { stream ->
                    val input = java.io.DataInputStream(stream)
                    for (i in 0 until sizes.length()) {
                        pcm = ByteArray(sizes.getInt(i) * 2)
                        input.readFully(pcm)
                        engine.timings = JSONArray()
                        val start = now()
                        val result = runtime.evaluate("evaluateSpeech()")
                        val elapsed = now() - start
                        val row = JSONObject(result).put("mode", mode).put("index", i)
                            .put("ms", elapsed).put("timings", engine.timings)
                        if (i == 0 || i == sizes.length() - 1) row.put("memory", memory())
                        report(row)
                    }
                    if (mode != "warmup") check(input.read() == -1)
                }
            }
        } finally {
            runtime.close()
        }
    }

    private suspend fun runEvaluation() {
        val groups = JSONObject(read("groups.json"))
        val file = File.createTempFile("sensevoice-", ".onnx", context.cacheDir)
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            assets.open("model_quant.onnx").use { input ->
                java.security.DigestInputStream(input, digest).use { source ->
                    file.outputStream().use { source.copyTo(it, 1024 * 1024) }
                }
            }
            val hash = digest.digest().toByteString().hex()
            check(hash == groups.getString("model"))
            val reuse = InstrumentationRegistry.getArguments().getString("output", "copy") == "reuse"
            val start = JSONObject().put("mode", "load").put("api", Build.VERSION.SDK_INT)
                .put("reuse", reuse)
                .put("abi", Build.SUPPORTED_ABIS.first()).put("cores", Runtime.getRuntime().availableProcessors())
                .put("heapBytes", Runtime.getRuntime().maxMemory()).put("threads", 2)
                .put("model", hash).put("dataset", groups.getString("dataset")).put("before", memory())
            val begin = now()
            val env = OrtEnvironment.getEnvironment()
            OrtSession.SessionOptions().use { options ->
                options.setIntraOpNumThreads(start.getInt("threads"))
                env.createSession(file.absolutePath, options).use { session ->
                    report(start.put("loadMs", now() - begin).put("ort", env.version).put("after", memory()))
                    evaluate(Recognizer(env, session, SenseVoiceFeatures(read("am.mvn")), reuse), groups)
                }
            }
        } finally {
            check(file.delete())
        }
    }

    private fun scanVideo(engine: OcrEngine): JSONObject {
        val video = assets.open("R.mp4").use { it.readBytes() }
        val client = OkHttpClient.Builder().addInterceptor {
            val request = it.request()
            val range = checkNotNull(request.header("Range")).removePrefix("bytes=").split("-")
            val start = range.first().toInt()
            val end = minOf(video.lastIndex, range.last().toInt())
            request.reply(206, video.copyOfRange(start, end + 1), "Content-Range", "bytes $start-$end/${video.size}")
        }.build()
        NativeHttp(client).use { http ->
            ProgressiveMediaSource(http, "https://upos-a.bilivideo.com/test.mp4").use { media ->
                OcrScanner(engine, media) {}.use { scanner ->
                    var frames = 0
                    var readings = 0
                    do {
                        val batch = JSONObject(scanner.next())
                        val ticks = batch.getJSONArray("ticks")
                        frames += ticks.length()
                        for (i in 0 until ticks.length()) readings += ticks.getJSONArray(i).length()
                    } while (!batch.getBoolean("done"))
                    check(frames == 240 && readings > 0)
                    return memory().put("frames", frames).put("readings", readings)
                }
            }
        }
    }

    private suspend fun runWithOcr(resident: Boolean): JSONObject {
        val dir = Files.createTempDirectory(context.cacheDir.toPath(), "ocr-memory").toFile()
        try {
            for (name in listOf("det.onnx", "tiny.onnx", "tiny.yml")) {
                assets.open(name).use { input -> dir.resolve(name).outputStream().use { input.copyTo(it) } }
            }
            val samples = JSONObject().put("resident", resident).put("before", memory())
            OcrEngine(dir) {}.use { engine ->
                samples.put("scanned", scanVideo(engine))
                samples.put("decoderClosed", memory())
                if (resident) runEvaluation()
            }
            samples.put("ocrClosed", memory())
            if (!resident) runEvaluation()
            return samples
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun transcribesAishell() = runBlocking {
        val samples = when (InstrumentationRegistry.getArguments().getString("ocr")) {
            null -> {
                runEvaluation()
                null
            }
            "release" -> runWithOcr(resident = false)
            "resident" -> runWithOcr(resident = true)
            else -> error("ocr 参数须为 release 或 resident。")
        }
        report(JSONObject().put("mode", "closed").put("memory", memory()).put("ocr", samples))
    }
}
