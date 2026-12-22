package com.biliscript.android

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.media.Image
import android.media.MediaFormat
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

private const val WIDTH = 640
private const val HEIGHT = 352
private const val LINE_HEIGHT = 48
private const val MAX_LINE_WIDTH = 3200
private const val CACHE_SIZE = 12

private data class Box(val x: Int, val y: Int, val width: Int, val height: Int) {
    fun json() = JSONObject().put("x", x).put("y", y).put("width", width).put("height", height)
}

private data class Line(val text: String, val score: Double)
private data class CachedLine(val box: Box, val pixels: IntArray, val line: Line)

private fun readAlphabet(config: File) = buildList<String> {
    add("")
    config.useLines { lines ->
        lines.dropWhile { it != "  character_dict:" }.drop(1).forEach { row ->
            require(row.startsWith("  - "))
            val symbol = row.substring(4).removeSurrounding("'").replace("''", "'")
            require(symbol.codePointCount(0, symbol.length) == 1)
            add(symbol)
        }
    }
    add(" ")
    require(size == 6906) { "画面字幕字典与模型不匹配，请重新下载模型。" }
}

private fun channel(mean: Double, std: Double) = FloatArray(256) { ((it / 255.0 - mean) / std).toFloat() }
private val detection = arrayOf(channel(0.485, 0.229), channel(0.456, 0.224), channel(0.406, 0.225))
private val recognition = Array(3) { channel(0.5, 0.5) }

private fun floats(count: Int): FloatBuffer =
    ByteBuffer.allocateDirect(count * Float.SIZE_BYTES).order(ByteOrder.nativeOrder()).asFloatBuffer()

internal class OcrEngine(modelDir: File, private val checkActive: () -> Unit) : Closeable {
    private val alphabet = readAlphabet(modelDir.resolve("tiny.yml"))
    private val env = OrtEnvironment.getEnvironment()
    private val detector: OrtSession
    private val recognizer: OrtSession
    private val pixels = IntArray(WIDTH * HEIGHT)
    private val queue = IntArray(WIDTH * HEIGHT)
    private val probability = FloatArray(WIDTH * HEIGHT)
    private val row = FloatArray(alphabet.size)
    private val normalized = FloatArray(3 * WIDTH * HEIGHT)
    private val input = floats(normalized.size)
    private val output = floats(MAX_LINE_WIDTH / 8 * alphabet.size)
    private val recent = ArrayDeque<CachedLine>()

    init {
        OrtSession.SessionOptions().use { options ->
            options.setIntraOpNumThreads(2)
            detector = env.createSession(modelDir.resolve("det.onnx").absolutePath, options)
            try {
                checkActive()
                recognizer = env.createSession(modelDir.resolve("tiny.onnx").absolutePath, options)
            } catch (error: Throwable) {
                detector.close()
                throw error
            }
        }
    }

    private fun infer(
        session: OrtSession, width: Int, height: Int, stride: Int,
        channels: Array<FloatArray>, shape: LongArray
    ): FloatBuffer {
        checkActive()
        val plane = height * stride
        for (y in 0 until height) {
            for (x in 0 until width) {
                val rgb = pixels[y * width + x]
                val i = y * stride + x
                normalized[i] = channels[0][rgb and 255]
                normalized[i + plane] = channels[1][(rgb shr 8) and 255]
                normalized[i + 2 * plane] = channels[2][rgb shr 16]
            }
            if (width < stride) {
                for (c in 0..2) {
                    val offset = c * plane + y * stride
                    normalized.fill(0f, offset + width, offset + stride)
                }
            }
        }
        input.clear()
        input.put(normalized, 0, 3 * plane).flip()
        output.clear()
        output.limit(shape.fold(1) { count, n -> count * n.toInt() })
        val inputShape = longArrayOf(1, 3, height.toLong(), stride.toLong())
        OnnxTensor.createTensor(env, input, inputShape).use { x ->
            OnnxTensor.createTensor(env, output, shape).use { y ->
                session.run(mapOf("x" to x), emptySet(), mapOf(session.outputNames.single() to y)).close()
            }
        }
        checkActive()
        output.rewind()
        return output
    }

    fun read(image: Image, format: MediaFormat): JSONArray {
        val frame = OcrPixels(image, format)
        frame.scale(pixels, WIDTH, HEIGHT, 0, 0, frame.width, frame.height)
        val shape = longArrayOf(1, 1, HEIGHT.toLong(), WIDTH.toLong())
        infer(detector, WIDTH, HEIGHT, WIDTH, detection, shape).get(probability)
        val lines = JSONArray()
        for (box in components()) {
            checkActive()
            val line = recognize(frame, box)
            if (line.text.isNotEmpty()) {
                lines.put(JSONObject().put("box", box.json()).put("text", line.text).put("score", line.score))
            }
        }
        return lines
    }

    private fun components(): List<Box> {
        val boxes = mutableListOf<Box>()
        for (i in probability.indices) {
            if (probability[i] <= 0.2f) continue
            var sum = probability[i].toDouble()
            var left = WIDTH
            var right = 0
            var top = HEIGHT
            var bottom = 0
            var count = 1
            var head = 0
            queue[0] = i
            probability[i] = 0f
            while (head < count) {
                val index = queue[head++]
                val x = index % WIDTH
                val y = index / WIDTH
                left = minOf(left, x)
                right = maxOf(right, x)
                top = minOf(top, y)
                bottom = maxOf(bottom, y)
                for (r in maxOf(0, y - 1)..minOf(HEIGHT - 1, y + 1)) {
                    for (c in maxOf(0, x - 1)..minOf(WIDTH - 1, x + 1)) {
                        val k = r * WIDTH + c
                        val p = probability[k]
                        if (p <= 0.2f) continue
                        sum += p
                        probability[k] = 0f
                        queue[count++] = k
                    }
                }
            }
            val w = right - left + 1
            val h = bottom - top + 1
            if (sum / count < 0.4 || h !in 8..28 || w < 18 || w < 1.2 * h) continue
            val pad = (0.7 * w * h / (w + h)).roundToInt()
            boxes.add(Box(left - pad, top - pad, w + 2 * pad, h + 2 * pad))
        }
        boxes.sortBy { 2 * it.y + it.height }
        return boxes
    }

    private fun recognize(frame: OcrPixels, box: Box): Line {
        val sx = frame.width.toDouble() / WIDTH
        val sy = frame.height.toDouble() / HEIGHT
        val x = (box.x * sx).roundToInt().coerceIn(0, frame.width - 1)
        val y = (box.y * sy).roundToInt().coerceIn(0, frame.height - 1)
        val w = (box.width * sx).roundToInt().coerceIn(1, frame.width - x)
        val h = (box.height * sy).roundToInt().coerceIn(1, frame.height - y)
        val scaled = LINE_HEIGHT.toDouble() * w / h
        val stride = scaled.toInt().coerceIn(320, MAX_LINE_WIDTH)
        val width = minOf(ceil(scaled).toInt(), stride)
        frame.scale(pixels, width, LINE_HEIGHT, x, y, w, h)
        val count = width * LINE_HEIGHT
        recent.firstOrNull { it.box == box && matches(it.pixels, count) }?.let { return it.line }

        // PP-OCRv6 tiny 的宽度维经三次下采样后为 floor((stride + 3) / 8)。
        val shape = longArrayOf(1, (stride + 3L) / 8, alphabet.size.toLong())
        val scores = infer(recognizer, width, LINE_HEIGHT, stride, recognition, shape)
        val line = decode(scores)
        if (line.score >= 0.95) {
            if (recent.size == CACHE_SIZE) recent.removeLast()
            recent.addFirst(CachedLine(box, pixels.copyOf(count), line))
        }
        return line
    }

    private fun matches(cached: IntArray, count: Int): Boolean {
        if (cached.size != count) return false
        for (start in 0 until count step 32) {
            val end = minOf(count, start + 32)
            var sum = 0
            for (i in start until end) {
                val a = pixels[i]
                val b = cached[i]
                for (shift in 0..16 step 8) {
                    val delta = abs(((a shr shift) and 255) - ((b shr shift) and 255))
                    if (delta > 36) return false
                    sum += delta
                }
            }
            if (sum > (end - start) * 4 * 5) return false
        }
        return true
    }

    private fun decode(scores: FloatBuffer): Line {
        var previous = -1
        var sum = 0.0
        var count = 0
        val text = StringBuilder()
        while (scores.hasRemaining()) {
            scores.get(row)
            var best = 0
            for (i in 1 until row.size) if (row[i] > row[best]) best = i
            if (best != 0 && best != previous) {
                text.append(alphabet[best])
                sum += row[best]
                count++
            }
            previous = best
        }
        return Line(text.toString(), if (count == 0) 0.0 else sum / count)
    }

    override fun close() {
        try {
            recognizer.close()
        } finally {
            detector.close()
        }
    }
}
