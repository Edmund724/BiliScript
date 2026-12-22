package com.biliscript.android

import android.graphics.ImageFormat
import android.media.Image
import android.media.MediaFormat
import kotlin.math.roundToInt

// MediaCodec 的色度平面既可能相互独立，也可能共用交错内存。
private class Plane(plane: Image.Plane) {
    private val bytes = plane.buffer
    private val start = bytes.position()
    private val row = plane.rowStride
    private val step = plane.pixelStride

    operator fun get(x: Int, y: Int): Int =
        bytes.get(start + y * row + x * step).toInt() and 255
}

private fun component(value: Int) = ((value + 128) shr 8).coerceIn(0, 255)

internal class OcrPixels(image: Image, format: MediaFormat) {
    init {
        require(image.format == ImageFormat.YUV_420_888) { "设备不支持读取该视频的像素格式，请更换视频后重试。" }
    }

    private val crop = image.cropRect
    val width = crop.width()
    val height = crop.height()
    private val planes = image.planes
    private val luma = Plane(planes[0])
    private val u = Plane(planes[1])
    private val v = Plane(planes[2])
    private val full = format.getInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED) ==
        MediaFormat.COLOR_RANGE_FULL
    private val bt709 = format.getInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709) ==
        MediaFormat.COLOR_STANDARD_BT709

    private fun color(y: Int, cb: Int, cr: Int): Int {
        val light = if (full) y * 256 else (y - 16) * 298
        val blue = if (full) cb else (cb * 255) / 224
        val red = if (full) cr else (cr * 255) / 224
        val r = light + red * if (bt709) 403 else 359
        val g = light - if (bt709) 48 * blue + 120 * red else 88 * blue + 183 * red
        val b = light + blue * if (bt709) 475 else 454
        return (component(r) shl 16) or (component(g) shl 8) or component(b)
    }

    // 在源帧上分别缩放检测图和文字行，避免从降采样后的检测图放大文字。
    fun scale(
        output: IntArray, columns: Int, rows: Int,
        left: Int, top: Int, sourceWidth: Int, sourceHeight: Int
    ) {
        var i = 0
        for (row in 0 until rows) {
            val py = coordinate(row, rows, sourceHeight)
            val y = crop.top + top + (py shr 8)
            val y1 = minOf(y + 1, crop.bottom - 1)
            val dy = py and 255
            for (column in 0 until columns) {
                val px = coordinate(column, columns, sourceWidth)
                val x = crop.left + left + (px shr 8)
                val x1 = minOf(x + 1, crop.right - 1)
                val dx = px and 255
                val upper = (256 - dx) * luma[x, y] + dx * luma[x1, y]
                val lower = (256 - dx) * luma[x, y1] + dx * luma[x1, y1]
                val value = ((256 - dy) * upper + dy * lower + 32768) shr 16
                val cx = (x + (dx shr 7)) shr 1
                val cy = (y + (dy shr 7)) shr 1
                output[i++] = color(value, u[cx, cy] - 128, v[cx, cy] - 128)
            }
        }
    }

    private fun coordinate(index: Int, count: Int, size: Int) =
        (((index + 0.5) * size / count - 0.5) * 256).roundToInt().coerceIn(0, (size - 1) * 256)
}
