package com.biliscript.android.ui.richmedia

import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import android.graphics.Bitmap
import android.util.LruCache
import java.security.MessageDigest

class RichMediaSnapshotCache(
    maxSizeKb: Int = DEFAULT_MAX_SIZE_KB
) {
    private val cache = object : LruCache<String, Bitmap>(maxSizeKb.coerceAtLeast(1024)) {
        override fun sizeOf(key: String, value: Bitmap): Int =
            (value.allocationByteCount / 1024).coerceAtLeast(1)
    }

    fun buildCacheKey(
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): String {
        val widthBucketPx = bucketWidthPx(widthPx)
        val raw = buildString {
            append(spec.kind.name)
            append('|')
            append(spec.source)
            append('|')
            append(widthBucketPx)
            append('|')
            append(theme.isDark)
            append('|')
            append(theme.isEditorial)
            append('|')
            append(theme.bodySize)
            append('|')
            append(theme.bodyLineHeight)
            append('|')
            append(theme.captionSize)
            append('|')
            append(theme.canvasHex)
            append('|')
            append(theme.cardHex)
            append('|')
            append(theme.textPrimaryHex)
            append('|')
            append(theme.accentHex)
        }
        return sha256Hex(raw)
    }

    fun get(key: String): Bitmap? {
        val bitmap = cache.get(key) ?: return null
        if (bitmap.isRecycled) {
            cache.remove(key)
            return null
        }
        return bitmap
    }

    fun put(key: String, bitmap: Bitmap) {
        if (bitmap.isRecycled) return
        cache.put(key, bitmap)
    }

    fun clear() {
        cache.evictAll()
    }

    fun sizeKb(): Int = cache.size()

    fun entryCount(): Int = cache.snapshot().size

    companion object {
        private const val MAX_CAP_KB = 20 * 1024
        private const val MIN_CAP_KB = 4 * 1024

        val DEFAULT_MAX_SIZE_KB: Int = minOf(
            MAX_CAP_KB,
            ((Runtime.getRuntime().maxMemory() / 1024L) / 8L).toInt().coerceAtLeast(MIN_CAP_KB)
        )

        val Default: RichMediaSnapshotCache by lazy { RichMediaSnapshotCache() }

        fun bucketWidthPx(widthPx: Int): Int {
            val clamped = widthPx.coerceIn(64, 2400)
            return ((clamped + 15) / 32) * 32
        }

        private fun sha256Hex(input: String): String {
            val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            val out = CharArray(bytes.size * 2)
            val digits = "0123456789abcdef"
            for (i in bytes.indices) {
                val v = bytes[i].toInt() and 0xFF
                out[i * 2] = digits[v ushr 4]
                out[i * 2 + 1] = digits[v and 0x0F]
            }
            return String(out)
        }
    }
}
