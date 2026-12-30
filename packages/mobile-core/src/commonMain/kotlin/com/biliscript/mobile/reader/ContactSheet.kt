package com.biliscript.mobile.reader

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

const val CONTACT_SHEET_PATCH_SIZE: Int = 32
const val CONTACT_SHEET_DEFAULT_WIDTH: Int = 960
const val CONTACT_SHEET_DEFAULT_GAP_PX: Int = 4
const val CONTACT_SHEET_DEFAULT_ASPECT_RATIO: Double = 16.0 / 9.0
const val CONTACT_SHEET_DEFAULT_PEAK_COUNT: Int = 6
const val CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU: Int = 8
const val CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS: Int = 3
const val CONTACT_SHEET_MAX_SIGNAL_BONUS: Double = 3.0

// 与桌面端 contact-sheet-renderer.ts 共用的渲染预算与视觉令牌（ARGB）。
const val CONTACT_SHEET_DEFAULT_MAX_BYTES: Int = 600 * 1024
const val CONTACT_SHEET_MIN_DOWNSCALED_WIDTH: Int = 320
val CONTACT_SHEET_DEFAULT_QUALITY_STEPS: List<Double> = listOf(0.84, 0.74, 0.64, 0.54, 0.44)

const val CONTACT_SHEET_BG_COLOR_ARGB: Long = 0xFF111318L          // #111318
const val CONTACT_SHEET_CELL_BG_COLOR_ARGB: Long = 0xFF000000L     // #000000
const val CONTACT_SHEET_BADGE_BG_COLOR_ARGB: Long = 0xD60C0E12L    // rgba(12, 14, 18, 0.84)
const val CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB: Long = 0x4DFFFFFFL // rgba(255, 255, 255, 0.30)
const val CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB: Long = 0xEBFBBF24L // rgba(251, 191, 36, 0.92)
const val CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB: Long = 0xFFFFFFFFL  // #FFFFFF

@Serializable
enum class ContactSheetMode(val wireValue: String) {
    @SerialName("storyboard")
    STORYBOARD("storyboard"),

    @SerialName("slides")
    SLIDES("slides"),

    @SerialName("peaks")
    PEAKS("peaks");

    companion object {
        fun fromWireValueOrNull(raw: String?): ContactSheetMode? = when (raw) {
            "storyboard" -> STORYBOARD
            "slides" -> SLIDES
            "peaks" -> PEAKS
            else -> null
        }

        fun parse(raw: String): ContactSheetMode =
            fromWireValueOrNull(raw)
                ?: throw IllegalArgumentException("""sheetMode 必须是 "storyboard"、"slides" 或 "peaks"""")
    }
}

@Serializable
enum class ContactSheetLayoutKind(val wireValue: String) {
    @SerialName("grid")
    GRID("grid"),

    @SerialName("weighted(2+4)")
    WEIGHTED_2_PLUS_4("weighted(2+4)")
}

@Serializable
enum class ContactSheetCellRole(val wireValue: String) {
    @SerialName("regular")
    REGULAR("regular"),

    @SerialName("primary")
    PRIMARY("primary"),

    @SerialName("secondary")
    SECONDARY("secondary")
}

@Serializable
data class ContactSheetCell(
    val index: Int,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val role: ContactSheetCellRole,
    val rank: Int? = null
)

@Serializable
data class ContactSheetLayout(
    val mode: ContactSheetMode,
    val layoutKind: ContactSheetLayoutKind,
    val canvasWidth: Int,
    val canvasHeight: Int,
    val gapPx: Int,
    val patchSize: Int,
    val columns: Int,
    val rows: Int,
    val cells: List<ContactSheetCell>
)

@Serializable
data class ContactSheetPlanOptions(
    val mode: ContactSheetMode,
    val frameCount: Int,
    val targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
    val gapPx: Int = CONTACT_SHEET_DEFAULT_GAP_PX,
    val aspectRatio: Double = CONTACT_SHEET_DEFAULT_ASPECT_RATIO,
    val patchSize: Int = CONTACT_SHEET_PATCH_SIZE
)

@Serializable
data class ContactSheetBadgeInput(
    val timestampSec: Double,
    val mode: ContactSheetMode? = null,
    val rank: Int? = null,
    val danmakuCount: Int? = null,
    val useHours: Boolean = false
)

@Serializable
data class DanmakuSignalTerm(
    val term: String,
    val weight: Double
)

val DANMAKU_SIGNAL_TERMS: List<DanmakuSignalTerm> = listOf(
    DanmakuSignalTerm("前方高能", 2.5),
    DanmakuSignalTerm("高能预警", 2.5),
    DanmakuSignalTerm("记笔记", 3.0),
    DanmakuSignalTerm("课代表", 2.5),
    DanmakuSignalTerm("名场面", 2.0),
    DanmakuSignalTerm("截图", 3.0),
    DanmakuSignalTerm("板书", 3.0),
    DanmakuSignalTerm("ppt", 3.0),
    DanmakuSignalTerm("总结", 2.5),
    DanmakuSignalTerm("公式", 2.5),
    DanmakuSignalTerm("重点", 2.0),
    DanmakuSignalTerm("笔记", 2.0),
    DanmakuSignalTerm("干货", 2.0),
    DanmakuSignalTerm("高能", 2.0),
    DanmakuSignalTerm("核能", 2.0),
    DanmakuSignalTerm("收藏", 1.5)
)

@Serializable
data class DanmakuPeakInputItem(
    val timeSec: Double,
    val content: String? = null,
    val count: Int? = null,
    val weight: Double? = null
)

@Serializable
data class SelectPeakTimestampsOptions(
    val durationSec: Double,
    val count: Int = CONTACT_SHEET_DEFAULT_PEAK_COUNT,
    val items: List<DanmakuPeakInputItem>,
    val bucketSec: Double? = null,
    val minGapSec: Double? = null,
    val minTotalDanmaku: Int = CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU,
    val minSignalBuckets: Int = CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS
)

@Serializable
data class PeakTimestampItem(
    val timeSec: Double,
    val rank: Int,
    val rawCount: Int,
    val weightedScore: Double,
    val matchedSignal: Boolean
)

@Serializable
enum class PeakFallbackReason(val wireValue: String) {
    @SerialName("insufficient_danmaku")
    INSUFFICIENT_DANMAKU("insufficient_danmaku"),

    @SerialName("insufficient_buckets")
    INSUFFICIENT_BUCKETS("insufficient_buckets")
}

@Serializable
data class PeakTimestampSelection(
    val items: List<PeakTimestampItem>,
    val timestamps: List<Double>,
    val usedFallback: Boolean,
    val fallbackReason: PeakFallbackReason? = null,
    val totalRawCount: Int,
    val bucketSec: Double
)

@Serializable
data class ContactSheetRequest(
    val mode: ContactSheetMode,
    val times: List<Double> = emptyList(),
    val spanSeconds: Double? = null,
    val maxFrames: Int? = null,
    val detail: String = "low"
)

@Serializable
data class ContactSheetAttachmentMeta(
    val mode: ContactSheetMode,
    val layoutKind: ContactSheetLayoutKind,
    val canvasWidth: Int,
    val canvasHeight: Int,
    val timestamps: List<Double>,
    val cellCount: Int,
    val droppedDarkCount: Int = 0,
    val droppedDuplicateCount: Int = 0,
    val usedDedupeFallback: Boolean = false,
    val usedPeakFallback: Boolean = false,
    val mime: String = "image/jpeg",
    val byteSize: Int = 0
)

fun alignToPatch(value: Double, patchSize: Int = CONTACT_SHEET_PATCH_SIZE): Int {
    require(patchSize > 0) { "patchSize 必须是正整数" }
    if (!value.isFinite() || value <= 0.0) {
        return patchSize
    }
    return ceil(value / patchSize).toInt() * patchSize
}

fun alignToPatch(value: Int, patchSize: Int = CONTACT_SHEET_PATCH_SIZE): Int =
    alignToPatch(value.toDouble(), patchSize)

private fun resolveGridDimensions(frameCount: Int): Pair<Int, Int> {
    if (frameCount <= 1) return 1 to 1
    if (frameCount == 2) return 2 to 1
    if (frameCount <= 4) return 2 to 2
    if (frameCount <= 6) return 3 to 2
    if (frameCount <= 9) return 3 to 3
    val cols = 4
    return cols to ceil(frameCount.toDouble() / cols).toInt()
}

private fun splitSpan(total: Int, parts: Int): IntArray {
    val safeTotal = maxOf(parts, total)
    val base = safeTotal / parts
    val remainder = safeTotal - base * parts
    return IntArray(parts) { index -> if (index < remainder) base + 1 else base }
}

fun planContactSheetLayout(options: ContactSheetPlanOptions): ContactSheetLayout {
    val mode = options.mode
    val frameCount = options.frameCount
    require(frameCount >= 1) { "frameCount 必须是大于或等于 1 的整数" }
    val patchSize = options.patchSize
    require(patchSize > 0) { "patchSize 必须是正整数" }
    val gapPx = if (options.gapPx >= 0) options.gapPx else CONTACT_SHEET_DEFAULT_GAP_PX
    val aspectRatio =
        if (options.aspectRatio.isFinite() && options.aspectRatio > 0.0) {
            options.aspectRatio
        } else {
            CONTACT_SHEET_DEFAULT_ASPECT_RATIO
        }
    val targetWidth = options.targetWidth
    val useWeighted = mode == ContactSheetMode.PEAKS && frameCount >= 3

    if (useWeighted) {
        val topCols = 2
        val bottomCount = frameCount - topCols
        val bottomCols = minOf(4, bottomCount)
        val bottomRows = ceil(bottomCount.toDouble() / bottomCols).toInt()
        val minCanvasWidth = maxOf(patchSize, bottomCols + (bottomCols + 1) * gapPx)
        val canvasWidth = alignToPatch(maxOf(targetWidth, minCanvasWidth), patchSize)

        val topWidths = splitSpan(canvasWidth - gapPx * (topCols + 1), topCols)
        val bottomWidths = splitSpan(canvasWidth - gapPx * (bottomCols + 1), bottomCols)
        val primaryBaseH = maxOf(1, jsMathRound(topWidths[0].toDouble() / aspectRatio).toInt())
        val secondarySpanW = if (bottomCount == 1) {
            floor((canvasWidth - gapPx * 5) / 4.0)
        } else {
            bottomWidths[0].toDouble()
        }
        val secondaryBaseH = maxOf(1, jsMathRound(secondarySpanW / aspectRatio).toInt())
        val rawHeight = gapPx + primaryBaseH + gapPx + bottomRows * secondaryBaseH + bottomRows * gapPx
        val canvasHeight = alignToPatch(rawHeight, patchSize)
        val extraHeight = maxOf(0, canvasHeight - rawHeight)
        val primaryHeight = primaryBaseH + extraHeight

        val cells = ArrayList<ContactSheetCell>(frameCount)
        var topX = gapPx
        for (col in 0 until topCols) {
            val width = topWidths[col]
            cells.add(
                ContactSheetCell(
                    index = col,
                    x = topX,
                    y = gapPx,
                    width = width,
                    height = primaryHeight,
                    role = ContactSheetCellRole.PRIMARY,
                    rank = col + 1
                )
            )
            topX += width + gapPx
        }

        var bottomY = gapPx + primaryHeight + gapPx
        for (row in 0 until bottomRows) {
            var bottomX = gapPx
            for (col in 0 until bottomCols) {
                val index = topCols + row * bottomCols + col
                if (index >= frameCount) break
                val width = bottomWidths[col]
                cells.add(
                    ContactSheetCell(
                        index = index,
                        x = bottomX,
                        y = bottomY,
                        width = width,
                        height = secondaryBaseH,
                        role = ContactSheetCellRole.SECONDARY,
                        rank = index + 1
                    )
                )
                bottomX += width + gapPx
            }
            bottomY += secondaryBaseH + gapPx
        }

        return ContactSheetLayout(
            mode = mode,
            layoutKind = ContactSheetLayoutKind.WEIGHTED_2_PLUS_4,
            canvasWidth = canvasWidth,
            canvasHeight = canvasHeight,
            gapPx = gapPx,
            patchSize = patchSize,
            columns = bottomCols,
            rows = 1 + bottomRows,
            cells = cells
        )
    }

    val (cols, rows) = resolveGridDimensions(frameCount)
    val minCanvasWidth = maxOf(patchSize, cols + (cols + 1) * gapPx)
    val canvasWidth = alignToPatch(maxOf(targetWidth, minCanvasWidth), patchSize)
    val colWidths = splitSpan(canvasWidth - gapPx * (cols + 1), cols)
    val baseCellH = maxOf(1, jsMathRound(colWidths[0].toDouble() / aspectRatio).toInt())
    val rawHeight = rows * baseCellH + (rows + 1) * gapPx
    val canvasHeight = alignToPatch(rawHeight, patchSize)
    val rowHeights = splitSpan(canvasHeight - gapPx * (rows + 1), rows)

    val cells = ArrayList<ContactSheetCell>(frameCount)
    var y = gapPx
    for (row in 0 until rows) {
        val height = rowHeights[row]
        var x = gapPx
        for (col in 0 until cols) {
            val index = row * cols + col
            if (index >= frameCount) break
            val width = colWidths[col]
            cells.add(
                ContactSheetCell(
                    index = index,
                    x = x,
                    y = y,
                    width = width,
                    height = height,
                    role = ContactSheetCellRole.REGULAR,
                    rank = if (mode == ContactSheetMode.PEAKS) index + 1 else null
                )
            )
            x += width + gapPx
        }
        y += height + gapPx
    }

    return ContactSheetLayout(
        mode = mode,
        layoutKind = ContactSheetLayoutKind.GRID,
        canvasWidth = canvasWidth,
        canvasHeight = canvasHeight,
        gapPx = gapPx,
        patchSize = patchSize,
        columns = cols,
        rows = rows,
        cells = cells
    )
}

private fun pad2(value: Long): String = if (value < 10L) "0$value" else value.toString()

private fun formatSheetClock(seconds: Double, useHours: Boolean = false): String {
    val total = maxOf(0L, floor(if (seconds.isFinite()) seconds else 0.0).toLong())
    val second = total % 60L
    val withHours = useHours || total >= 3600L
    if (!withHours) {
        return "${pad2(total / 60L)}:${pad2(second)}"
    }
    val hour = total / 3600L
    val minute = (total % 3600L) / 60L
    return "$hour:${pad2(minute)}:${pad2(second)}"
}

fun formatContactSheetBadge(item: ContactSheetBadgeInput): String {
    val clock = formatSheetClock(item.timestampSec, item.useHours)
    val hasRank = item.rank != null && item.rank > 0
    val hasCount = item.danmakuCount != null && item.danmakuCount >= 0
    val rankPrefix = if (hasRank) "#${item.rank} " else ""
    val countSuffix = if (hasCount) " · ${item.danmakuCount}" else ""
    if (item.mode == ContactSheetMode.PEAKS || hasRank || hasCount) {
        return "$rankPrefix$clock$countSuffix"
    }
    return clock
}

fun selectStoryboardTimestamps(durationSec: Double, count: Int): List<Double> {
    if (!durationSec.isFinite() || durationSec <= 0.0 || count <= 0) {
        return emptyList()
    }
    val maxTime = if (durationSec >= 1.0) durationSec - 0.1 else durationSec
    val out = ArrayList<Double>(count)
    for (i in 0 until count) {
        val raw = ((i + 0.5) / count) * durationSec
        val clamped = maxOf(0.0, minOf(maxTime, raw))
        val rounded = roundTenth(clamped)
        if (out.isEmpty() || out.last() != rounded) {
            out.add(rounded)
        }
    }
    return out
}

fun computeDanmakuSignalWeight(content: String): Double {
    val normalized = content.trim().lowercase()
    if (normalized.isEmpty()) {
        return 1.0
    }
    var maxBonus = 0.0
    for (entry in DANMAKU_SIGNAL_TERMS) {
        if (entry.term in normalized && entry.weight > maxBonus) {
            maxBonus = entry.weight
        }
    }
    return 1.0 + minOf(CONTACT_SHEET_MAX_SIGNAL_BONUS, maxBonus)
}

fun resolveDanmakuBucketSec(durationSec: Double): Double =
    when {
        durationSec <= 120.0 -> 5.0
        durationSec <= 900.0 -> 10.0
        else -> 30.0
    }

private class PeakBucket(
    val startSec: Double,
    val endSec: Double,
    var rawCount: Int = 0,
    var weightedScore: Double = 0.0,
    var matchedSignal: Boolean = false
)

private fun buildStoryboardFallback(
    durationSec: Double,
    count: Int,
    reason: PeakFallbackReason,
    totalRawCount: Int,
    bucketSec: Double
): PeakTimestampSelection {
    val timestamps = selectStoryboardTimestamps(durationSec, count)
    return PeakTimestampSelection(
        items = timestamps.mapIndexed { index, timeSec ->
            PeakTimestampItem(
                timeSec = timeSec,
                rank = index + 1,
                rawCount = 0,
                weightedScore = 0.0,
                matchedSignal = false
            )
        },
        timestamps = timestamps,
        usedFallback = true,
        fallbackReason = reason,
        totalRawCount = totalRawCount,
        bucketSec = bucketSec
    )
}

fun selectPeakTimestamps(options: SelectPeakTimestampsOptions): PeakTimestampSelection {
    val durationSec = options.durationSec
    val count = options.count
    if (!durationSec.isFinite() || durationSec <= 0.0 || count <= 0) {
        return PeakTimestampSelection(
            items = emptyList(),
            timestamps = emptyList(),
            usedFallback = true,
            fallbackReason = PeakFallbackReason.INSUFFICIENT_DANMAKU,
            totalRawCount = 0,
            bucketSec = options.bucketSec ?: 5.0
        )
    }
    val bucketSec =
        if (options.bucketSec != null && options.bucketSec.isFinite() && options.bucketSec > 0.0) {
            options.bucketSec
        } else {
            resolveDanmakuBucketSec(durationSec)
        }
    val minGapSec =
        if (options.minGapSec != null && options.minGapSec.isFinite() && options.minGapSec >= 0.0) {
            options.minGapSec
        } else {
            maxOf(bucketSec, minOf(30.0, floor(durationSec / maxOf(2, count * 2))))
        }
    val minTotalDanmaku = options.minTotalDanmaku
    val minSignalBuckets = options.minSignalBuckets

    val buckets = LinkedHashMap<Int, PeakBucket>()
    var totalRawCount = 0

    for (item in options.items) {
        if (!item.timeSec.isFinite() || item.timeSec < 0.0 || item.timeSec > durationSec) {
            continue
        }
        val itemCount = if (item.count != null && item.count > 0) item.count else 1
        val signalWeight = if (item.content != null) computeDanmakuSignalWeight(item.content) else 1.0
        val effectiveWeight =
            if (item.weight != null && item.weight.isFinite() && item.weight > 0.0) {
                item.weight
            } else {
                signalWeight
            }

        val bucketIndex = floor(minOf(maxOf(0.0, durationSec - 0.001), item.timeSec) / bucketSec).toInt()
        val startSec = bucketIndex * bucketSec
        val endSec = minOf(durationSec, startSec + bucketSec)
        val bucket = buckets.getOrPut(bucketIndex) { PeakBucket(startSec, endSec) }
        bucket.rawCount += itemCount
        bucket.weightedScore += itemCount * effectiveWeight
        if (signalWeight > 1.0) {
            bucket.matchedSignal = true
        }
        totalRawCount += itemCount
    }

    if (totalRawCount < minTotalDanmaku) {
        return buildStoryboardFallback(
            durationSec,
            count,
            PeakFallbackReason.INSUFFICIENT_DANMAKU,
            totalRawCount,
            bucketSec
        )
    }
    if (buckets.size < minSignalBuckets) {
        return buildStoryboardFallback(
            durationSec,
            count,
            PeakFallbackReason.INSUFFICIENT_BUCKETS,
            totalRawCount,
            bucketSec
        )
    }

    val maxTime = if (durationSec >= 1.0) durationSec - 0.1 else durationSec
    data class RankedBucket(
        val startSec: Double,
        val timeSec: Double,
        val rawCount: Int,
        val weightedScore: Double,
        val matchedSignal: Boolean
    )

    val rankedBuckets = buckets.values
        .map { bucket ->
            RankedBucket(
                startSec = bucket.startSec,
                timeSec = roundTenth(maxOf(0.0, minOf(maxTime, (bucket.startSec + bucket.endSec) / 2.0))),
                rawCount = bucket.rawCount,
                weightedScore = roundThousandth(bucket.weightedScore),
                matchedSignal = bucket.matchedSignal
            )
        }
        .sortedWith { a, b ->
            when {
                b.weightedScore != a.weightedScore -> b.weightedScore.compareTo(a.weightedScore)
                b.rawCount != a.rawCount -> b.rawCount.compareTo(a.rawCount)
                else -> a.startSec.compareTo(b.startSec)
            }
        }

    val picked = ArrayList<PeakTimestampItem>(minOf(count, rankedBuckets.size))
    for (candidate in rankedBuckets) {
        if (picked.size >= count) break
        val tooClose = picked.any { existing -> abs(candidate.timeSec - existing.timeSec) < minGapSec }
        if (tooClose) continue
        picked.add(
            PeakTimestampItem(
                timeSec = candidate.timeSec,
                rank = picked.size + 1,
                rawCount = candidate.rawCount,
                weightedScore = candidate.weightedScore,
                matchedSignal = candidate.matchedSignal
            )
        )
    }

    if (picked.size < minOf(count, minSignalBuckets)) {
        return buildStoryboardFallback(
            durationSec,
            count,
            PeakFallbackReason.INSUFFICIENT_BUCKETS,
            totalRawCount,
            bucketSec
        )
    }

    return PeakTimestampSelection(
        items = picked,
        timestamps = picked.map { it.timeSec },
        usedFallback = false,
        fallbackReason = null,
        totalRawCount = totalRawCount,
        bucketSec = bucketSec
    )
}
