package com.biliscript.android.ui.chat

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_BYTES
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_COUNT
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_EDGE
import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_TOTAL_BYTES
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

internal object ImageWebpCompressor {
    const val IMAGE_MAX_COUNT = CHAT_IMAGE_MAX_COUNT
    const val IMAGE_MAX_EDGE = CHAT_IMAGE_MAX_EDGE
    const val IMAGE_WEBP_INITIAL_QUALITY = 90
    const val IMAGE_MAX_BYTES = CHAT_IMAGE_MAX_BYTES
    const val IMAGE_MAX_TOTAL_BYTES = CHAT_IMAGE_MAX_TOTAL_BYTES
    const val IMAGE_OUTPUT_MIME = "image/webp"

    private val QUALITY_LADDER = intArrayOf(90, 80, 70, 60, 50, 40, 30)

    data class BatchCompressResult(
        val added: List<ChatImageAttachment>,
        val errorMessage: String? = null
    )

    fun fitImageSize(width: Int, height: Int, maxEdge: Int = IMAGE_MAX_EDGE): Pair<Int, Int> {
        val safeW = width.coerceAtLeast(1)
        val safeH = height.coerceAtLeast(1)
        val longest = max(safeW, safeH)
        if (longest <= maxEdge) return safeW to safeH
        val scale = maxEdge.toDouble() / longest.toDouble()
        return (safeW * scale).roundToInt().coerceAtLeast(1) to
            (safeH * scale).roundToInt().coerceAtLeast(1)
    }

    fun calculateInSampleSize(width: Int, height: Int, maxEdge: Int = IMAGE_MAX_EDGE): Int {
        val longest = max(width, height)
        var sample = 1
        while (longest / (sample * 2) >= maxEdge) {
            sample *= 2
        }
        return sample
    }

    fun compressBitmap(
        bitmap: Bitmap,
        name: String = "image.webp",
        existingCount: Int = 0,
        existingTotalBytes: Long = 0L
    ): Result<ChatImageAttachment> {
        if (existingCount >= IMAGE_MAX_COUNT) {
            return Result.failure(IllegalArgumentException("最多可添加 $IMAGE_MAX_COUNT 张图片附件。"))
        }
        if (bitmap.width <= 0 || bitmap.height <= 0) {
            return Result.failure(IllegalArgumentException("图片尺寸无效，无法添加。"))
        }

        val (targetW, targetH) = fitImageSize(bitmap.width, bitmap.height, IMAGE_MAX_EDGE)
        val scaled = if (targetW != bitmap.width || targetH != bitmap.height) {
            Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
        } else {
            bitmap
        }

        return try {
            val encodedBytes = encodeWebpWithinLimit(scaled)
                ?: return Result.failure(IllegalStateException("图片压缩后仍超过 1 MB，请换一张更小的图片。"))
            if (existingTotalBytes + encodedBytes.size > IMAGE_MAX_TOTAL_BYTES) {
                return Result.failure(IllegalArgumentException("图片附件总大小不能超过 4 MB。"))
            }
            val base64 = Base64.encodeToString(encodedBytes, Base64.NO_WRAP)
            val safeName = sanitizeImageName(name)
            Result.success(
                ChatImageAttachment(
                    id = "img-${UUID.randomUUID()}",
                    name = safeName,
                    mime = IMAGE_OUTPUT_MIME,
                    dataUrl = "data:$IMAGE_OUTPUT_MIME;base64,$base64",
                    sizeBytes = encodedBytes.size.toLong()
                )
            )
        } catch (error: Throwable) {
            Result.failure(IllegalStateException("图片编码失败：${error.message ?: "未知错误"}", error))
        } finally {
            if (scaled !== bitmap && !scaled.isRecycled) {
                scaled.recycle()
            }
        }
    }

    suspend fun compressUri(
        context: Context,
        uri: Uri,
        existingCount: Int = 0,
        existingTotalBytes: Long = 0L
    ): Result<ChatImageAttachment> = withContext(Dispatchers.IO) {
        if (existingCount >= IMAGE_MAX_COUNT) {
            return@withContext Result.failure(IllegalArgumentException("最多可添加 $IMAGE_MAX_COUNT 张图片附件。"))
        }
        val resolver = context.contentResolver
        val displayName = queryDisplayName(context, uri) ?: "image.webp"

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, bounds)
            }
        }.onFailure { error ->
            return@withContext Result.failure(IllegalStateException("无法读取图片文件：${error.message ?: "读取失败"}", error))
        }

        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            return@withContext Result.failure(IllegalArgumentException("不支持该图片格式或图片已损坏。"))
        }

        val sampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, IMAGE_MAX_EDGE)
        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val decoded = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, decodeOpts)
            }
        }.getOrNull() ?: return@withContext Result.failure(IllegalStateException("图片解码失败，请重新选择。"))

        val exifOrientation = runCatching {
            resolver.openInputStream(uri)?.use { stream ->
                ExifInterface(stream).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL
                )
            }
        }.getOrNull() ?: ExifInterface.ORIENTATION_NORMAL

        val oriented = applyExifOrientation(decoded, exifOrientation)
        try {
            compressBitmap(
                bitmap = oriented,
                name = displayName,
                existingCount = existingCount,
                existingTotalBytes = existingTotalBytes
            )
        } finally {
            if (oriented !== decoded && !oriented.isRecycled) {
                oriented.recycle()
            }
            if (!decoded.isRecycled) {
                decoded.recycle()
            }
        }
    }

    suspend fun compressUris(
        context: Context,
        uris: List<Uri>,
        existing: List<ChatImageAttachment>
    ): BatchCompressResult {
        if (uris.isEmpty()) return BatchCompressResult(emptyList())
        val added = mutableListOf<ChatImageAttachment>()
        var currentCount = existing.size
        var currentTotalBytes = existing.sumOf { it.sizeBytes }
        var firstError: String? = null

        for (uri in uris) {
            if (currentCount >= IMAGE_MAX_COUNT) {
                if (firstError == null) {
                    firstError = "最多可添加 $IMAGE_MAX_COUNT 张图片附件，已忽略超出部分。"
                }
                break
            }
            compressUri(
                context = context,
                uri = uri,
                existingCount = currentCount,
                existingTotalBytes = currentTotalBytes
            ).onSuccess { item ->
                added.add(item)
                currentCount += 1
                currentTotalBytes += item.sizeBytes
            }.onFailure { err ->
                if (firstError == null) firstError = err.message
            }
        }
        return BatchCompressResult(added = added, errorMessage = firstError)
    }

    fun decodeDataUrlToBitmap(dataUrl: String, maxEdgePx: Int = 512): Bitmap? {
        val rawBase64 = if (dataUrl.startsWith("data:", ignoreCase = true) && dataUrl.contains(",")) {
            dataUrl.substringAfter(',').trim()
        } else {
            dataUrl.trim()
        }
        if (rawBase64.isEmpty()) return null
        val bytes = runCatching { Base64.decode(rawBase64, Base64.DEFAULT) }.getOrNull() ?: return null
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val opts = BitmapFactory.Options().apply {
            inSampleSize = calculateInSampleSize(bounds.outWidth, bounds.outHeight, maxEdgePx)
        }
        return runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) }.getOrNull()
    }

    private fun encodeWebpWithinLimit(bitmap: Bitmap): ByteArray? {
        val format = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Bitmap.CompressFormat.WEBP_LOSSY
        } else {
            @Suppress("DEPRECATION")
            Bitmap.CompressFormat.WEBP
        }
        val out = ByteArrayOutputStream()
        for (quality in QUALITY_LADDER) {
            out.reset()
            val ok = bitmap.compress(format, quality, out)
            if (!ok) continue
            val bytes = out.toByteArray()
            if (bytes.size <= IMAGE_MAX_BYTES) {
                return bytes
            }
        }
        return null
    }

    private fun applyExifOrientation(bitmap: Bitmap, orientation: Int): Bitmap {
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.preScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.preScale(1f, -1f)
            else -> return bitmap
        }
        return runCatching {
            Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
        }.getOrDefault(bitmap)
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? {
        return runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
            }
        }.getOrNull()
    }

    private fun sanitizeImageName(raw: String): String {
        val clean = raw.replace(Regex("[\\r\\n\\u0000]+"), " ").trim()
        if (clean.isEmpty()) return "image.webp"
        val base = clean.substringBeforeLast('.', clean).ifBlank { "image" }
        return "$base.webp"
    }
}
