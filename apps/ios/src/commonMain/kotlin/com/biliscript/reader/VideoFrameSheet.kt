package com.biliscript.reader

import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_BYTES
import com.biliscript.mobile.chat.ChatImageAttachment
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_CELL_BG_COLOR_ARGB
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_ASPECT_RATIO
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_GAP_PX
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_MAX_BYTES
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_PEAK_COUNT
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_QUALITY_STEPS
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_WIDTH
import com.biliscript.mobile.reader.CONTACT_SHEET_MIN_DOWNSCALED_WIDTH
import com.biliscript.mobile.reader.CONTACT_SHEET_PATCH_SIZE
import com.biliscript.mobile.reader.ContactSheetAttachmentMeta
import com.biliscript.mobile.reader.ContactSheetBadgeInput
import com.biliscript.mobile.reader.ContactSheetLayout
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.ContactSheetPlanOptions
import com.biliscript.mobile.reader.DanmakuPeakInputItem
import com.biliscript.mobile.reader.FrameDedupeOptions
import com.biliscript.mobile.reader.SelectPeakTimestampsOptions
import com.biliscript.mobile.reader.SimpleFrameDedupeCandidate
import com.biliscript.mobile.reader.alignToPatch
import com.biliscript.mobile.reader.computeFrameFingerprintFromRgba
import com.biliscript.mobile.reader.filterDistinctFrames
import com.biliscript.mobile.reader.formatContactSheetBadge
import com.biliscript.mobile.reader.planContactSheetLayout
import com.biliscript.mobile.reader.selectPeakTimestamps
import com.biliscript.mobile.reader.selectStoryboardTimestamps
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlin.io.encoding.Base64
import kotlin.math.floor
import kotlin.uuid.Uuid

internal const val CONTACT_SHEET_PROBE_WIDTH = 36
internal const val CONTACT_SHEET_PROBE_HEIGHT = 32
internal const val CONTACT_SHEET_DEFAULT_FRAME_COUNT = CONTACT_SHEET_DEFAULT_PEAK_COUNT
internal const val CONTACT_SHEET_MAX_FRAME_COUNT = 12
internal const val CONTACT_SHEET_SLIDES_MAX_CANDIDATES = 16

internal enum class ContactSheetFitMode {
    CONTAIN,
    COVER
}

internal class DecodedFrameProbe(
    val timestampSec: Double,
    val width: Int,
    val height: Int,
    val rgba: ByteArray
)

internal data class ContactSheetDrawFrame(
    val timestampSec: Double,
    val badgeText: String,
    val rank: Int? = null,
    val danmakuCount: Int? = null,
    val fitMode: ContactSheetFitMode
)

internal data class ContactSheetRenderRequest(
    val layout: ContactSheetLayout,
    val frames: List<ContactSheetDrawFrame>,
    val quality: Double,
    val backgroundColorArgb: Long = CONTACT_SHEET_BG_COLOR_ARGB,
    val cellBackgroundColorArgb: Long = CONTACT_SHEET_CELL_BG_COLOR_ARGB,
    val badgeBgColorArgb: Long = CONTACT_SHEET_BADGE_BG_COLOR_ARGB,
    val badgeBorderDefaultArgb: Long = CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB,
    val badgeBorderPrimaryArgb: Long = CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB,
    val badgeTextColorArgb: Long = CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB
)

internal interface ContactSheetRendererPort {
    suspend fun sampleProbe(
        timestampSec: Double,
        probeWidth: Int = CONTACT_SHEET_PROBE_WIDTH,
        probeHeight: Int = CONTACT_SHEET_PROBE_HEIGHT
    ): DecodedFrameProbe?

    suspend fun renderSheetJpeg(request: ContactSheetRenderRequest): ByteArray?

    fun close() {}
}

internal data class VideoFrameSheetInput(
    val mode: ContactSheetMode,
    val durationSec: Double,
    val times: List<Double> = emptyList(),
    val maxFrames: Int = CONTACT_SHEET_DEFAULT_FRAME_COUNT,
    val danmakuItems: List<DanmakuPeakInputItem> = emptyList(),
    val targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
    val gapPx: Int = CONTACT_SHEET_DEFAULT_GAP_PX,
    val aspectRatio: Double = CONTACT_SHEET_DEFAULT_ASPECT_RATIO,
    val maxBytes: Int = CONTACT_SHEET_DEFAULT_MAX_BYTES,
    val qualitySteps: List<Double> = CONTACT_SHEET_DEFAULT_QUALITY_STEPS,
    val dedupeOptions: FrameDedupeOptions = FrameDedupeOptions()
)

internal class VideoFrameSheetResult(
    val jpegBytes: ByteArray,
    val meta: ContactSheetAttachmentMeta,
    val quality: Double,
    val usedDownscale: Boolean
) {
    fun toChatImageAttachment(id: String = Uuid.random().toString()): ChatImageAttachment {
        if (jpegBytes.isEmpty() || jpegBytes.size > CHAT_IMAGE_MAX_BYTES) {
            throw AttachmentRejected("拼图体积超过 1 MB，无法作为对话图片发送。")
        }
        return ChatImageAttachment(
            id = id,
            name = "${meta.mode.wireValue}-${meta.cellCount}f.jpg",
            mime = meta.mime,
            dataUrl = "data:${meta.mime};base64," + Base64.encode(jpegBytes),
            sizeBytes = jpegBytes.size.toLong()
        )
    }
}

internal class VideoFrameSheetService(
    private val renderer: ContactSheetRendererPort
) {
    fun close() {
        renderer.close()
    }

    suspend fun generate(input: VideoFrameSheetInput): VideoFrameSheetResult {
        require(input.durationSec.isFinite() && input.durationSec > 0.0) { "视频时长无效，无法生成拼图。" }
        require(input.maxBytes > 0) { "拼图体积上限必须是正整数。" }
        require(input.qualitySteps.isNotEmpty()) { "JPEG 质量档位不能为空。" }

        val targetCount = input.maxFrames.coerceIn(1, CONTACT_SHEET_MAX_FRAME_COUNT)
        val useHours = input.durationSec >= 3600.0
        val selection = selectFrames(input, targetCount, useHours)
        if (selection.frames.isEmpty()) {
            throw AttachmentRejected("未能提取到有效视频画面，请稍后重试。")
        }

        val initialWidth = alignToPatch(
            maxOf(CONTACT_SHEET_MIN_DOWNSCALED_WIDTH, input.targetWidth),
            CONTACT_SHEET_PATCH_SIZE
        )
        val encoded = encodeWithinBudget(input, selection.frames, initialWidth)
        val meta = ContactSheetAttachmentMeta(
            mode = input.mode,
            layoutKind = encoded.layout.layoutKind,
            canvasWidth = encoded.layout.canvasWidth,
            canvasHeight = encoded.layout.canvasHeight,
            timestamps = selection.frames.map { it.timestampSec },
            cellCount = selection.frames.size,
            droppedDarkCount = selection.droppedDarkCount,
            droppedDuplicateCount = selection.droppedDuplicateCount,
            usedDedupeFallback = selection.usedDedupeFallback,
            usedPeakFallback = selection.usedPeakFallback,
            mime = "image/jpeg",
            byteSize = encoded.jpegBytes.size
        )
        return VideoFrameSheetResult(
            jpegBytes = encoded.jpegBytes,
            meta = meta,
            quality = encoded.quality,
            usedDownscale = encoded.layout.canvasWidth < initialWidth
        )
    }

    private class SelectedFrames(
        val frames: List<ContactSheetDrawFrame>,
        val droppedDarkCount: Int = 0,
        val droppedDuplicateCount: Int = 0,
        val usedDedupeFallback: Boolean = false,
        val usedPeakFallback: Boolean = false
    )

    private class EncodedSheet(
        val layout: ContactSheetLayout,
        val jpegBytes: ByteArray,
        val quality: Double
    )

    private suspend fun selectFrames(
        input: VideoFrameSheetInput,
        targetCount: Int,
        useHours: Boolean
    ): SelectedFrames = when (input.mode) {
        ContactSheetMode.STORYBOARD -> {
            val times = if (input.times.isNotEmpty()) {
                normalizeTimestamps(input.times, input.durationSec, targetCount)
            } else {
                selectStoryboardTimestamps(input.durationSec, targetCount)
            }
            SelectedFrames(
                frames = times.map { time ->
                    ContactSheetDrawFrame(
                        timestampSec = time,
                        badgeText = formatContactSheetBadge(
                            ContactSheetBadgeInput(
                                timestampSec = time,
                                mode = ContactSheetMode.STORYBOARD,
                                useHours = useHours
                            )
                        ),
                        fitMode = ContactSheetFitMode.COVER
                    )
                }
            )
        }

        ContactSheetMode.SLIDES -> {
            val candidates = if (input.times.isNotEmpty()) {
                normalizeTimestamps(input.times, input.durationSec, CONTACT_SHEET_SLIDES_MAX_CANDIDATES)
            } else {
                val sampleCount = maxOf(targetCount, minOf(CONTACT_SHEET_SLIDES_MAX_CANDIDATES, targetCount * 2))
                selectStoryboardTimestamps(input.durationSec, sampleCount)
            }
            val fingerprints = mutableListOf<SimpleFrameDedupeCandidate>()
            for (time in candidates) {
                val probe = renderer.sampleProbe(
                    timestampSec = time,
                    probeWidth = CONTACT_SHEET_PROBE_WIDTH,
                    probeHeight = CONTACT_SHEET_PROBE_HEIGHT
                ) ?: continue
                val fp = computeFrameFingerprintFromRgba(probe.rgba, probe.width, probe.height)
                fingerprints.add(
                    SimpleFrameDedupeCandidate(
                        timestampSec = probe.timestampSec,
                        dhash = fp.dhash,
                        meanLuma = fp.meanLuma,
                        lumaStdDev = fp.lumaStdDev
                    )
                )
            }
            if (fingerprints.isEmpty()) {
                throw AttachmentRejected("未能采样视频画面用于去重，请稍后重试。")
            }
            val deduped = filterDistinctFrames(fingerprints, input.dedupeOptions)
            val kept = pickEvenly(deduped.kept, targetCount)
            SelectedFrames(
                frames = kept.map { item ->
                    ContactSheetDrawFrame(
                        timestampSec = item.timestampSec,
                        badgeText = formatContactSheetBadge(
                            ContactSheetBadgeInput(
                                timestampSec = item.timestampSec,
                                mode = ContactSheetMode.SLIDES,
                                useHours = useHours
                            )
                        ),
                        fitMode = ContactSheetFitMode.CONTAIN
                    )
                },
                droppedDarkCount = deduped.darkDroppedCount,
                droppedDuplicateCount = deduped.duplicateDroppedCount,
                usedDedupeFallback = deduped.usedFallback
            )
        }

        ContactSheetMode.PEAKS -> {
            val selection = selectPeakTimestamps(
                SelectPeakTimestampsOptions(
                    durationSec = input.durationSec,
                    count = targetCount,
                    items = input.danmakuItems
                )
            )
            SelectedFrames(
                frames = selection.items.map { peak ->
                    val count = if (selection.usedFallback) null else peak.rawCount
                    ContactSheetDrawFrame(
                        timestampSec = peak.timeSec,
                        badgeText = formatContactSheetBadge(
                            ContactSheetBadgeInput(
                                timestampSec = peak.timeSec,
                                mode = ContactSheetMode.PEAKS,
                                rank = peak.rank,
                                danmakuCount = count,
                                useHours = useHours
                            )
                        ),
                        rank = peak.rank,
                        danmakuCount = count,
                        fitMode = ContactSheetFitMode.COVER
                    )
                },
                usedPeakFallback = selection.usedFallback
            )
        }
    }

    private suspend fun encodeWithinBudget(
        input: VideoFrameSheetInput,
        frames: List<ContactSheetDrawFrame>,
        initialWidth: Int
    ): EncodedSheet {
        var currentWidth = initialWidth
        var renderedAny = false
        while (true) {
            val layout = planContactSheetLayout(
                ContactSheetPlanOptions(
                    mode = input.mode,
                    frameCount = frames.size,
                    targetWidth = currentWidth,
                    gapPx = input.gapPx,
                    aspectRatio = input.aspectRatio,
                    patchSize = CONTACT_SHEET_PATCH_SIZE
                )
            )
            for (quality in input.qualitySteps) {
                val bytes = renderer.renderSheetJpeg(
                    ContactSheetRenderRequest(
                        layout = layout,
                        frames = frames,
                        quality = quality
                    )
                ) ?: continue
                renderedAny = true
                if (bytes.isNotEmpty() && bytes.size <= input.maxBytes) {
                    return EncodedSheet(layout, bytes, quality)
                }
            }
            if (currentWidth <= CONTACT_SHEET_MIN_DOWNSCALED_WIDTH) break
            val aligned = alignToPatch(floor(currentWidth * 0.75), CONTACT_SHEET_PATCH_SIZE)
            currentWidth = when {
                aligned < currentWidth -> maxOf(CONTACT_SHEET_MIN_DOWNSCALED_WIDTH, aligned)
                else -> maxOf(CONTACT_SHEET_MIN_DOWNSCALED_WIDTH, currentWidth - CONTACT_SHEET_PATCH_SIZE)
            }
        }
        if (!renderedAny) {
            throw AttachmentRejected("拼图合成失败，请检查视频播放地址后重试。")
        }
        throw AttachmentRejected("拼图压缩后仍超过 ${input.maxBytes / 1024} KB 上限，请减少抽帧数量后重试。")
    }
}

private fun normalizeTimestamps(rawTimes: List<Double>, durationSec: Double, limit: Int): List<Double> {
    val maxTime = if (durationSec >= 1.0) durationSec - 0.1 else durationSec
    val sorted = rawTimes
        .filter { it.isFinite() }
        .map { floor(it.coerceIn(0.0, maxTime) * 10.0 + 0.5) / 10.0 }
        .distinct()
        .sorted()
    return pickEvenly(sorted, limit)
}

private fun <T> pickEvenly(items: List<T>, limit: Int): List<T> {
    if (items.size <= limit) return items
    if (limit <= 1) return listOf(items.first())
    return List(limit) { index ->
        val pos = ((index.toDouble() / (limit - 1)) * (items.size - 1)).toInt()
        items[pos.coerceIn(0, items.lastIndex)]
    }
}

internal fun extractDanmakuPeakItems(digest: JsonObject?): List<DanmakuPeakInputItem> {
    if (digest == null) return emptyList()
    val items = mutableListOf<DanmakuPeakInputItem>()

    val hotspots = digest["hotspots"] as? JsonArray
    val hotspotRanges = mutableListOf<Pair<Double, Double>>()
    if (hotspots != null) {
        for (entry in hotspots) {
            val obj = entry as? JsonObject ?: continue
            val start = (obj["startSec"] as? JsonPrimitive)?.doubleOrNull ?: continue
            val end = (obj["endSec"] as? JsonPrimitive)?.doubleOrNull ?: continue
            val count = (obj["count"] as? JsonPrimitive)?.intOrNull ?: continue
            if (!start.isFinite() || !end.isFinite() || end <= start || count <= 0) continue
            hotspotRanges.add(start to end)
            val examples = obj["examples"] as? JsonArray
            val sampleText = examples?.firstOrNull()
                ?.let { (it as? JsonObject)?.get("content") as? JsonPrimitive }
                ?.takeIf { it.isString }
                ?.content
            items.add(
                DanmakuPeakInputItem(
                    timeSec = (start + end) / 2.0,
                    content = sampleText,
                    count = count
                )
            )
        }
    }

    for (key in listOf("upItems", "featuredItems")) {
        val array = digest[key] as? JsonArray ?: continue
        for (entry in array) {
            val obj = entry as? JsonObject ?: continue
            val timeSec = (obj["timeSec"] as? JsonPrimitive)?.doubleOrNull ?: continue
            if (!timeSec.isFinite() || timeSec < 0.0) continue
            if (hotspotRanges.any { (start, end) -> timeSec in start..end }) continue
            val content = (obj["content"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val count = (obj["count"] as? JsonPrimitive)?.intOrNull?.takeIf { it > 0 } ?: 1
            items.add(
                DanmakuPeakInputItem(
                    timeSec = timeSec,
                    content = content,
                    count = count
                )
            )
        }
    }
    return items
}

internal fun isAllowedBiliVideoMediaUrl(raw: String): Boolean {
    if (!raw.startsWith("https://", ignoreCase = true)) return false
    if (raw.any { it == '\\' || it.code <= 0x20 || it.code == 0x7f }) return false
    val afterScheme = raw.substring(8)
    val authority = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
    if (authority.isEmpty() || '@' in authority || ':' in authority) return false
    val host = authority.lowercase()
    if (host == "mcdn.bilivideo.cn" || host.endsWith(".mcdn.bilivideo.cn")) return false
    return host.endsWith(".bilivideo.com") || host.endsWith(".bilivideo.cn") || host.endsWith(".akamaized.net")
}

internal fun parsePlayUrlCandidates(payload: JsonObject): List<String> {
    if ((payload["code"] as? JsonPrimitive)?.intOrNull != 0) return emptyList()
    val data = (payload["data"] as? JsonObject) ?: (payload["result"] as? JsonObject) ?: return emptyList()
    val info = (data["video_info"] as? JsonObject) ?: data
    if (isPreviewFlag(payload) || isPreviewFlag(data) || isPreviewFlag(info)) return emptyList()
    val durl = info["durl"] as? JsonArray ?: return emptyList()
    val urls = linkedSetOf<String>()
    for (entry in durl) {
        val item = entry as? JsonObject ?: continue
        val primary = (item["url"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (primary != null && isAllowedBiliVideoMediaUrl(primary)) urls.add(primary)
        val backups = item["backup_url"] as? JsonArray
        if (backups != null) {
            for (backup in backups) {
                val url = (backup as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
                if (isAllowedBiliVideoMediaUrl(url)) urls.add(url)
            }
        }
    }
    return urls.toList()
}

private fun isPreviewFlag(obj: JsonObject): Boolean {
    val value = obj["is_preview"] as? JsonPrimitive ?: return false
    return value.content == "true" || value.intOrNull == 1
}
