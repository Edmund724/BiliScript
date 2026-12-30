package com.biliscript.android.ui.chat

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_PEAK_COUNT
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.DanmakuPeakInputItem
import com.biliscript.mobile.reader.FrameVisualFingerprint
import com.biliscript.mobile.reader.PeakTimestampItem
import com.biliscript.mobile.reader.SelectPeakTimestampsOptions
import com.biliscript.mobile.reader.computeFrameFingerprintFromRgba
import com.biliscript.mobile.reader.selectPeakTimestamps
import com.biliscript.mobile.reader.selectStoryboardTimestamps
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import kotlin.math.floor

internal const val FRAME_PROBE_WIDTH = 36
internal const val FRAME_PROBE_HEIGHT = 32
internal const val CONTACT_SHEET_DEFAULT_MAX_FRAMES = 6
internal const val CONTACT_SHEET_MAX_SLIDE_CANDIDATES = 24
internal const val CONTACT_SHEET_MAX_FRAMES_LIMIT = 16

internal data class ResolvedSheetTimestamps(
    val timestamps: List<Double>,
    val peakItemsByTimestamp: Map<Double, PeakTimestampItem> = emptyMap(),
    val usedPeakFallback: Boolean = false
)

internal object FrameProbe {
    /**
     * 将任意 Bitmap 缩放到 36×32 的软件 ARGB_8888 画布并提取 RGBA 字节数组。
     * Android `Bitmap.Config.ARGB_8888` 的 `copyPixelsToBuffer` 输出字节序为 R,G,B,A，
     * 与共享层 `computeFrameFingerprintFromRgba` 契约一致。
     */
    fun extractRgbaPixels(
        bitmap: Bitmap,
        targetWidth: Int = FRAME_PROBE_WIDTH,
        targetHeight: Int = FRAME_PROBE_HEIGHT
    ): ByteArray {
        require(!bitmap.isRecycled && bitmap.width > 0 && bitmap.height > 0) {
            "无法读取无效或已回收的帧图像"
        }
        require(targetWidth > 0 && targetHeight > 0) { "探针目标尺寸必须为正整数" }
        val probeBitmap = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(probeBitmap)
            val paint = Paint(Paint.FILTER_BITMAP_FLAG)
            val srcRect = Rect(0, 0, bitmap.width, bitmap.height)
            val dstRect = Rect(0, 0, targetWidth, targetHeight)
            canvas.drawBitmap(bitmap, srcRect, dstRect, paint)
            val rgba = ByteArray(targetWidth * targetHeight * 4)
            probeBitmap.copyPixelsToBuffer(ByteBuffer.wrap(rgba))
            return rgba
        } finally {
            probeBitmap.recycle()
        }
    }

    fun computeFrameFingerprint(bitmap: Bitmap): FrameVisualFingerprint =
        computeFrameFingerprintFromRgba(
            rgba = extractRgbaPixels(bitmap, FRAME_PROBE_WIDTH, FRAME_PROBE_HEIGHT),
            width = FRAME_PROBE_WIDTH,
            height = FRAME_PROBE_HEIGHT
        )

    /**
     * 将阅读器缓存的 `danmakuDigest` JSON 转换为共享 `selectPeakTimestamps` 输入。
     * 优先采用 `hotspots` 的真实分段计数；若摘要无 hotspot，或精选/UP 主弹幕落在 hotspot 区间之外，
     * 则补充对应条目以避免重复放大同一热点计数。
     */
    fun parseDanmakuPeakItems(digest: JSONObject?): List<DanmakuPeakInputItem> {
        if (digest == null) return emptyList()
        val result = ArrayList<DanmakuPeakInputItem>()
        val hotspotRanges = ArrayList<Pair<Double, Double>>()

        digest.optJSONArray("hotspots")?.let { hotspots ->
            for (i in 0 until hotspots.length()) {
                val hotspot = hotspots.optJSONObject(i) ?: continue
                val startSec = hotspot.optDouble("startSec", Double.NaN)
                val endSec = hotspot.optDouble("endSec", Double.NaN)
                val count = hotspot.optInt("count", 0)
                if (!startSec.isFinite() || !endSec.isFinite() || count <= 0) continue
                val safeStart = maxOf(0.0, startSec)
                val safeEnd = maxOf(safeStart, endSec)
                hotspotRanges.add(safeStart to safeEnd)
                val examplesText = joinExcerptContents(hotspot.optJSONArray("examples"))
                result.add(
                    DanmakuPeakInputItem(
                        timeSec = (safeStart + safeEnd) / 2.0,
                        content = examplesText.ifBlank { null },
                        count = count
                    )
                )
            }
        }

        fun appendDigestItems(array: JSONArray?) {
            if (array == null) return
            for (i in 0 until array.length()) {
                val item = array.optJSONObject(i) ?: continue
                val timeSec = item.optDouble("timeSec", Double.NaN)
                if (!timeSec.isFinite() || timeSec < 0.0) continue
                if (hotspotRanges.any { (start, end) -> timeSec in start..end }) continue
                val content = item.optString("content").trim().ifEmpty { null }
                val count = item.optInt("count", 1).coerceAtLeast(1)
                val weight = item.optDouble("weight", Double.NaN)
                    .takeIf { it.isFinite() && it > 0.0 }
                result.add(
                    DanmakuPeakInputItem(
                        timeSec = timeSec,
                        content = content,
                        count = count,
                        weight = weight
                    )
                )
            }
        }

        appendDigestItems(digest.optJSONArray("upItems"))
        appendDigestItems(digest.optJSONArray("featuredItems"))
        return result
    }

    fun resolveContactSheetTimestamps(
        mode: ContactSheetMode,
        durationSec: Double,
        maxFrames: Int = CONTACT_SHEET_DEFAULT_MAX_FRAMES,
        danmakuDigest: JSONObject? = null,
        explicitTimes: List<Double> = emptyList()
    ): ResolvedSheetTimestamps {
        val targetCount = maxFrames.coerceIn(1, CONTACT_SHEET_MAX_FRAMES_LIMIT)
        if (explicitTimes.isNotEmpty()) {
            val sanitized = sanitizeTimestamps(explicitTimes, durationSec, targetCount)
            return ResolvedSheetTimestamps(timestamps = sanitized)
        }
        if (!durationSec.isFinite() || durationSec <= 0.0) {
            return ResolvedSheetTimestamps(timestamps = emptyList())
        }
        return when (mode) {
            ContactSheetMode.STORYBOARD -> ResolvedSheetTimestamps(
                timestamps = selectStoryboardTimestamps(durationSec, targetCount)
            )
            ContactSheetMode.SLIDES -> {
                // 板书/PPT 去重模式多采 2 倍候选帧，为 dHash 去重与暗帧过滤留出余量。
                val candidateCount = minOf(
                    CONTACT_SHEET_MAX_SLIDE_CANDIDATES,
                    maxOf(targetCount, targetCount * 2)
                )
                ResolvedSheetTimestamps(
                    timestamps = selectStoryboardTimestamps(durationSec, candidateCount)
                )
            }
            ContactSheetMode.PEAKS -> {
                val peakItems = parseDanmakuPeakItems(danmakuDigest)
                val selection = selectPeakTimestamps(
                    SelectPeakTimestampsOptions(
                        durationSec = durationSec,
                        count = targetCount,
                        items = peakItems
                    )
                )
                val byTime = LinkedHashMap<Double, PeakTimestampItem>(selection.items.size)
                for (item in selection.items) {
                    byTime[item.timeSec] = item
                }
                ResolvedSheetTimestamps(
                    timestamps = selection.timestamps,
                    peakItemsByTimestamp = byTime,
                    usedPeakFallback = selection.usedFallback
                )
            }
        }
    }

    internal fun sanitizeTimestamps(
        rawTimes: List<Double>,
        durationSec: Double,
        maxCount: Int = CONTACT_SHEET_MAX_FRAMES_LIMIT
    ): List<Double> {
        val hasDuration = durationSec.isFinite() && durationSec > 0.0
        val maxTime = when {
            !hasDuration -> Double.MAX_VALUE
            durationSec >= 1.0 -> durationSec - 0.1
            else -> durationSec
        }
        val out = ArrayList<Double>(minOf(rawTimes.size, maxCount))
        val seenTenths = HashSet<Long>()
        for (time in rawTimes) {
            if (!time.isFinite()) continue
            val clamped = time.coerceIn(0.0, maxTime)
            val rounded = floor(clamped * 10.0 + 0.5) / 10.0
            val key = (rounded * 10.0).toLong()
            if (seenTenths.add(key)) {
                out.add(rounded)
                if (out.size >= maxCount) break
            }
        }
        return out.sorted()
    }

    private fun joinExcerptContents(excerpts: JSONArray?): String {
        if (excerpts == null || excerpts.length() == 0) return ""
        return buildString {
            for (i in 0 until excerpts.length()) {
                val text = excerpts.optJSONObject(i)?.optString("content")?.trim().orEmpty()
                if (text.isEmpty()) continue
                if (isNotEmpty()) append(' ')
                append(text)
            }
        }
    }
}
