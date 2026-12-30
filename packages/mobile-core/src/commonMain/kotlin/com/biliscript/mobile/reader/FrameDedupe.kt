package com.biliscript.mobile.reader

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.math.floor
import kotlin.math.sqrt

const val DHASH_WIDTH: Int = 9
const val DHASH_HEIGHT: Int = 8
const val DHASH_GRAY_LENGTH: Int = DHASH_WIDTH * DHASH_HEIGHT
const val DHASH_HEX_LENGTH: Int = 16

const val DEFAULT_DHASH_MAX_DISTANCE: Int = 6
const val DEFAULT_DARK_FRAME_LUMA_THRESHOLD: Double = 18.0
const val DEFAULT_DARK_FRAME_STDDEV_THRESHOLD: Double = 12.0

private const val HEX_DIGITS: String = "0123456789abcdef"

@Serializable
data class FrameLumaStats(
    val meanLuma: Double,
    val lumaStdDev: Double
)

@Serializable
data class FrameVisualFingerprint(
    val dhash: String,
    val meanLuma: Double,
    val lumaStdDev: Double
)

@Serializable
data class DarkFrameOptions(
    val darkLumaThreshold: Double = DEFAULT_DARK_FRAME_LUMA_THRESHOLD,
    val darkStdDevThreshold: Double = DEFAULT_DARK_FRAME_STDDEV_THRESHOLD
)

interface FrameDedupeCandidate {
    val timestampSec: Double
    val dhash: String
    val meanLuma: Double
    val lumaStdDev: Double
}

@Serializable
data class SimpleFrameDedupeCandidate(
    override val timestampSec: Double,
    override val dhash: String,
    override val meanLuma: Double,
    override val lumaStdDev: Double
) : FrameDedupeCandidate

@Serializable
data class FrameDedupeOptions(
    val maxHammingDistance: Int = DEFAULT_DHASH_MAX_DISTANCE,
    val darkLumaThreshold: Double = DEFAULT_DARK_FRAME_LUMA_THRESHOLD,
    val darkStdDevThreshold: Double = DEFAULT_DARK_FRAME_STDDEV_THRESHOLD,
    val keepFallbackWhenEmpty: Boolean = true
)

@Serializable
enum class FrameDropReason(val wireValue: String) {
    @SerialName("dark")
    DARK("dark"),

    @SerialName("duplicate")
    DUPLICATE("duplicate")
}

data class DroppedFrame<T : FrameDedupeCandidate>(
    val item: T,
    val reason: FrameDropReason,
    val distance: Int? = null,
    val matchedTimestampSec: Double? = null
)

data class FrameDedupeResult<T : FrameDedupeCandidate>(
    val kept: List<T>,
    val dropped: List<DroppedFrame<T>>,
    val usedFallback: Boolean,
    val darkDroppedCount: Int,
    val duplicateDroppedCount: Int
)

// 与 ECMAScript Math.round 一致（半数朝 +∞ 取整），避免 kotlin.math.round 的银行家舍入差异。
internal fun jsMathRound(value: Double): Double {
    if (!value.isFinite()) return value
    val floored = floor(value)
    val rounded = if (value - floored >= 0.5) floored + 1.0 else floored
    return if (rounded == 0.0) 0.0 else rounded
}

internal fun roundTenth(value: Double): Double {
    val rounded = jsMathRound(value * 10.0) / 10.0
    return if (rounded == 0.0) 0.0 else rounded
}

internal fun roundThousandth(value: Double): Double {
    val rounded = jsMathRound(value * 1000.0) / 1000.0
    return if (rounded == 0.0) 0.0 else rounded
}

private fun hexNibble(ch: Char): Int = when (ch) {
    in '0'..'9' -> ch - '0'
    in 'a'..'f' -> ch - 'a' + 10
    in 'A'..'F' -> ch - 'A' + 10
    else -> -1
}

private fun parseDHashPair(hex: String): Pair<Int, Int> {
    val normalized = hex.trim()
    require(normalized.length == DHASH_HEX_LENGTH) { "无效的 64 位 dHash 十六进制字符串: $hex" }
    var hi = 0
    var lo = 0
    for (i in 0 until DHASH_HEX_LENGTH) {
        val nibble = hexNibble(normalized[i])
        require(nibble >= 0) { "无效的 64 位 dHash 十六进制字符串: $hex" }
        if (i < 8) {
            hi = (hi shl 4) or nibble
        } else {
            lo = (lo shl 4) or nibble
        }
    }
    return hi to lo
}

private fun formatDHashHex(hi: Int, lo: Int): String {
    val chars = CharArray(DHASH_HEX_LENGTH)
    for (i in 0 until 8) {
        chars[i] = HEX_DIGITS[(hi ushr (28 - i * 4)) and 0xF]
        chars[i + 8] = HEX_DIGITS[(lo ushr (28 - i * 4)) and 0xF]
    }
    return chars.concatToString()
}

fun dhashHexToULong(hex: String): ULong {
    val (hi, lo) = parseDHashPair(hex)
    return (hi.toUInt().toULong() shl 32) or lo.toUInt().toULong()
}

fun downsampleRgbaToGray(
    rgba: ByteArray,
    width: Int,
    height: Int,
    outWidth: Int = DHASH_WIDTH,
    outHeight: Int = DHASH_HEIGHT
): ByteArray {
    require(width > 0 && height > 0) { "无效的源图像尺寸" }
    require(outWidth > 0 && outHeight > 0) { "无效的目标灰度图尺寸" }
    val requiredLength = width.toLong() * height.toLong() * 4L
    require(rgba.size.toLong() >= requiredLength) {
        "RGBA 像素长度不足：期望至少 $requiredLength，实际 ${rgba.size}"
    }

    val gray = ByteArray(outWidth * outHeight)
    for (dy in 0 until outHeight) {
        val rawY0 = (dy * height) / outHeight
        val y0 = minOf(height - 1, rawY0)
        val y1 = maxOf(y0 + 1, minOf(height, ((dy + 1) * height) / outHeight))
        for (dx in 0 until outWidth) {
            val rawX0 = (dx * width) / outWidth
            val x0 = minOf(width - 1, rawX0)
            val x1 = maxOf(x0 + 1, minOf(width, ((dx + 1) * width) / outWidth))

            // 使用 Long 累加，防止 1080p/4K 源帧盒式采样溢出 Int。
            var sumLuma = 0L
            var count = 0L
            for (sy in y0 until y1) {
                val rowOffset = sy * width
                for (sx in x0 until x1) {
                    val offset = (rowOffset + sx) * 4
                    val r = rgba[offset].toInt() and 0xFF
                    val g = rgba[offset + 1].toInt() and 0xFF
                    val b = rgba[offset + 2].toInt() and 0xFF
                    sumLuma += 299L * r + 587L * g + 114L * b
                    count += 1L
                }
            }
            val denom = count * 1000L
            gray[dy * outWidth + dx] = ((sumLuma + denom / 2L) / denom).toInt().toByte()
        }
    }
    return gray
}

fun computeDHashFromGray(gray: ByteArray): String {
    require(gray.size >= DHASH_GRAY_LENGTH) {
        "灰度数组长度不足：期望至少 $DHASH_GRAY_LENGTH，实际 ${gray.size}"
    }
    var hi = 0
    var lo = 0
    for (y in 0 until DHASH_HEIGHT) {
        val rowOffset = y * DHASH_WIDTH
        for (x in 0 until DHASH_HEIGHT) {
            val left = gray[rowOffset + x].toInt() and 0xFF
            val right = gray[rowOffset + x + 1].toInt() and 0xFF
            if (left < right) {
                val bitIndex = y * DHASH_HEIGHT + x
                if (bitIndex < 32) {
                    hi = hi or (1 shl (31 - bitIndex))
                } else {
                    lo = lo or (1 shl (63 - bitIndex))
                }
            }
        }
    }
    return formatDHashHex(hi, lo)
}

fun computeLumaStatsFromGray(gray: ByteArray): FrameLumaStats {
    val length = gray.size
    require(length > 0) { "灰度数组不能为空" }
    var sum = 0.0
    for (i in 0 until length) {
        sum += (gray[i].toInt() and 0xFF).toDouble()
    }
    val meanLuma = sum / length
    var varianceSum = 0.0
    for (i in 0 until length) {
        val delta = (gray[i].toInt() and 0xFF).toDouble() - meanLuma
        varianceSum += delta * delta
    }
    val lumaStdDev = sqrt(varianceSum / length)
    return FrameLumaStats(
        meanLuma = roundThousandth(meanLuma),
        lumaStdDev = roundThousandth(lumaStdDev)
    )
}

fun computeFrameFingerprintFromGray(gray: ByteArray): FrameVisualFingerprint {
    require(gray.size == DHASH_GRAY_LENGTH) {
        "指纹灰度数组长度必须为 $DHASH_GRAY_LENGTH，实际 ${gray.size}"
    }
    val dhash = computeDHashFromGray(gray)
    val stats = computeLumaStatsFromGray(gray)
    return FrameVisualFingerprint(
        dhash = dhash,
        meanLuma = stats.meanLuma,
        lumaStdDev = stats.lumaStdDev
    )
}

fun computeDHashFromRgba(rgba: ByteArray, width: Int, height: Int): String =
    computeDHashFromGray(downsampleRgbaToGray(rgba, width, height, DHASH_WIDTH, DHASH_HEIGHT))

fun computeFrameFingerprintFromRgba(rgba: ByteArray, width: Int, height: Int): FrameVisualFingerprint =
    computeFrameFingerprintFromGray(downsampleRgbaToGray(rgba, width, height, DHASH_WIDTH, DHASH_HEIGHT))

fun hammingDistance(a: String, b: String): Int {
    val (aHi, aLo) = parseDHashPair(a)
    val (bHi, bLo) = parseDHashPair(b)
    return (aHi xor bHi).countOneBits() + (aLo xor bLo).countOneBits()
}

fun isDarkFrame(
    stats: FrameLumaStats,
    maxMeanLuma: Double = DEFAULT_DARK_FRAME_LUMA_THRESHOLD,
    maxStdDev: Double = DEFAULT_DARK_FRAME_STDDEV_THRESHOLD
): Boolean = stats.meanLuma < maxMeanLuma && stats.lumaStdDev < maxStdDev

fun isDarkFrame(stats: FrameLumaStats, options: DarkFrameOptions): Boolean =
    isDarkFrame(stats, options.darkLumaThreshold, options.darkStdDevThreshold)

private class IndexedCandidate<T : FrameDedupeCandidate>(
    val order: Int,
    val item: T
)

private class IndexedDropped<T : FrameDedupeCandidate>(
    val entry: IndexedCandidate<T>,
    val dropped: DroppedFrame<T>
)

private fun <T : FrameDedupeCandidate> compareFallbackPriority(
    a: IndexedCandidate<T>,
    b: IndexedCandidate<T>
): Int {
    if (a.item.lumaStdDev != b.item.lumaStdDev) {
        return b.item.lumaStdDev.compareTo(a.item.lumaStdDev)
    }
    if (a.item.meanLuma != b.item.meanLuma) {
        return b.item.meanLuma.compareTo(a.item.meanLuma)
    }
    if (a.item.timestampSec != b.item.timestampSec) {
        return a.item.timestampSec.compareTo(b.item.timestampSec)
    }
    return a.order.compareTo(b.order)
}

fun <T : FrameDedupeCandidate> filterDistinctFrames(
    candidates: List<T>,
    options: FrameDedupeOptions = FrameDedupeOptions()
): FrameDedupeResult<T> {
    if (candidates.isEmpty()) {
        return FrameDedupeResult(
            kept = emptyList(),
            dropped = emptyList(),
            usedFallback = false,
            darkDroppedCount = 0,
            duplicateDroppedCount = 0
        )
    }

    val maxDistance = options.maxHammingDistance
    val keepFallbackWhenEmpty = options.keepFallbackWhenEmpty
    val ordered = candidates
        .mapIndexed { index, item -> IndexedCandidate(index, item) }
        .sortedWith { a, b ->
            if (a.item.timestampSec != b.item.timestampSec) {
                a.item.timestampSec.compareTo(b.item.timestampSec)
            } else {
                a.order.compareTo(b.order)
            }
        }

    val lit = ArrayList<IndexedCandidate<T>>(ordered.size)
    val dropped = ArrayList<IndexedDropped<T>>()
    var darkDroppedCount = 0
    var duplicateDroppedCount = 0

    for (entry in ordered) {
        val stats = FrameLumaStats(entry.item.meanLuma, entry.item.lumaStdDev)
        if (isDarkFrame(stats, options.darkLumaThreshold, options.darkStdDevThreshold)) {
            dropped.add(IndexedDropped(entry, DroppedFrame(entry.item, FrameDropReason.DARK)))
            darkDroppedCount += 1
            continue
        }
        lit.add(entry)
    }

    if (lit.isEmpty() && keepFallbackWhenEmpty) {
        val best = ordered.minWithOrNull(::compareFallbackPriority)
        if (best != null) {
            val remainingDropped = dropped
                .filter { it.entry.order != best.order }
                .map { it.dropped }
            return FrameDedupeResult(
                kept = listOf(best.item),
                dropped = remainingDropped,
                usedFallback = true,
                darkDroppedCount = maxOf(0, darkDroppedCount - 1),
                duplicateDroppedCount = 0
            )
        }
    }

    var usedFallback = false
    val kept = ArrayList<T>()
    for (entry in lit) {
        var matchedItem: T? = null
        var matchedDistance = 0
        for (existing in kept) {
            val distance = hammingDistance(existing.dhash, entry.item.dhash)
            if (distance <= maxDistance) {
                matchedItem = existing
                matchedDistance = distance
                break
            }
        }
        if (matchedItem != null) {
            dropped.add(
                IndexedDropped(
                    entry = entry,
                    dropped = DroppedFrame(
                        item = entry.item,
                        reason = FrameDropReason.DUPLICATE,
                        distance = matchedDistance,
                        matchedTimestampSec = matchedItem.timestampSec
                    )
                )
            )
            duplicateDroppedCount += 1
            continue
        }
        kept.add(entry.item)
    }

    if (kept.isEmpty() && keepFallbackWhenEmpty) {
        val best = ordered.minWithOrNull(::compareFallbackPriority)
        if (best != null) {
            usedFallback = true
            val bestIndex = dropped.indexOfFirst { it.entry.order == best.order }
            if (bestIndex >= 0) {
                val removed = dropped.removeAt(bestIndex).dropped
                when (removed.reason) {
                    FrameDropReason.DARK -> darkDroppedCount = maxOf(0, darkDroppedCount - 1)
                    FrameDropReason.DUPLICATE -> duplicateDroppedCount = maxOf(0, duplicateDroppedCount - 1)
                }
            }
            kept.add(best.item)
        }
    }

    return FrameDedupeResult(
        kept = kept,
        dropped = dropped.map { it.dropped },
        usedFallback = usedFallback,
        darkDroppedCount = darkDroppedCount,
        duplicateDroppedCount = duplicateDroppedCount
    )
}
