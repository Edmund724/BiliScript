@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.reader.*
import kotlin.io.encoding.Base64
import kotlin.math.floor
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import platform.posix.*

internal const val HARMONY_PROBE_WIDTH = 36
internal const val HARMONY_PROBE_HEIGHT = 32
private const val DEFAULT_MAX_FRAMES = 6
private const val SLIDES_CANDIDATE_FLOOR = 10
private const val SLIDES_CANDIDATE_CAP = 18
private const val MAX_CONTACT_SHEET_VIDEO_BYTES = 32L * 1024 * 1024
private const val MAX_DANMAKU_SEGMENTS = 4
private const val DANMAKU_SEGMENT_SECONDS = 360.0
private const val MAX_DANMAKU_SEG_BYTES = 4 * 1024 * 1024
private val contactSheetMediaUrlPattern = Regex("""https://([a-zA-Z0-9.-]+)/[^\s\\#]*""")

internal data class HarmonyVideoSourceMeta(
    val sourceUri: String,
    val durationSec: Double,
    val width: Int,
    val height: Int
)

internal data class HarmonyFrameProbe(
    val timestampSec: Double,
    val fingerprint: FrameVisualFingerprint
)

internal data class HarmonyContactSheetResult(
    val attachment: ChatImageAttachment,
    val meta: ContactSheetAttachmentMeta
)

internal interface HarmonyContactSheetHost {
    suspend fun pickLocalVideo(): HarmonyVideoSourceMeta?
    suspend fun probeFrames(
        sourceUri: String,
        timestampsSec: List<Double>,
        probeWidth: Int = HARMONY_PROBE_WIDTH,
        probeHeight: Int = HARMONY_PROBE_HEIGHT
    ): Pair<HarmonyVideoSourceMeta, List<HarmonyFrameProbe>>
    suspend fun renderSheet(
        sourceUri: String,
        layout: ContactSheetLayout,
        timestampsSec: List<Double>,
        badges: List<String>,
        fitMode: String,
        quality: Double
    ): ByteArray
}

internal fun argbToCssRgba(argb: Long): String {
    val a = ((argb ushr 24) and 0xFFL).toInt()
    val r = ((argb ushr 16) and 0xFFL).toInt()
    val g = ((argb ushr 8) and 0xFFL).toInt()
    val b = (argb and 0xFFL).toInt()
    if (a == 255) {
        return "rgb($r,$g,$b)"
    }
    val alphaThousandths = ((a * 1000L + 127L) / 255L)
    val whole = alphaThousandths / 1000L
    val frac = (alphaThousandths % 1000L).toString().padStart(3, '0')
    return "rgba($r,$g,$b,$whole.$frac)"
}

private fun allowedContactSheetMediaUrl(url: String): Boolean {
    val host = contactSheetMediaUrlPattern.matchEntire(url)?.groupValues?.get(1)?.lowercase() ?: return false
    if (url.any(Char::isISOControl) || host == "mcdn.bilivideo.cn" || host.endsWith(".mcdn.bilivideo.cn")) return false
    return host.endsWith(".bilivideo.com") || host.endsWith(".bilivideo.cn") || host.endsWith(".akamaized.net")
}

private fun readExactAndDeleteTempBytes(path: String, expectedSize: Int): ByteArray {
    val input = fopen(path, "rb")
    unlink(path)
    checkNotNull(input) { "探测帧临时文件不可读" }
    return try {
        require(expectedSize > 0)
        val bytes = ByteArray(expectedSize)
        val read = bytes.usePinned { fread(it.addressOf(0), 1u, expectedSize.toULong(), input) }
        check(read == expectedSize.toULong() && fgetc(input) == EOF) { "探测帧长度与预期不符" }
        bytes
    } finally {
        fclose(input)
    }
}

internal object ArkTsContactSheetHost : HarmonyContactSheetHost {
    override suspend fun pickLocalVideo(): HarmonyVideoSourceMeta? {
        val result = HarmonyHostBridge.invokeHost(buildJsonObject {
            put("action", "pickVideo")
        })
        if (result.cancelled) return null
        if (!result.ok) throw AttachmentError(result.error ?: "无法选择视频，请重试。")
        val obj = Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
        return HarmonyVideoSourceMeta(
            sourceUri = obj.getValue("sourceUri").jsonPrimitive.content,
            durationSec = obj["durationSec"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
            width = obj["width"]?.jsonPrimitive?.intOrNull ?: 0,
            height = obj["height"]?.jsonPrimitive?.intOrNull ?: 0
        )
    }

    override suspend fun probeFrames(
        sourceUri: String,
        timestampsSec: List<Double>,
        probeWidth: Int,
        probeHeight: Int
    ): Pair<HarmonyVideoSourceMeta, List<HarmonyFrameProbe>> {
        val cacheDir = checkNotNull(HarmonyHostBridge.paths.value).cacheDir
        val result = HarmonyHostBridge.invokeHost(buildJsonObject {
            put("action", "probeVideoFrames")
            put("sourceUri", sourceUri)
            putJsonArray("timestampsSec") { timestampsSec.forEach { add(it) } }
            put("probeWidth", probeWidth)
            put("probeHeight", probeHeight)
        })
        if (!result.ok) throw AttachmentError(result.error ?: "视频抽帧失败，请重试。")
        val obj = Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
        val meta = HarmonyVideoSourceMeta(
            sourceUri = sourceUri,
            durationSec = obj["durationSec"]?.jsonPrimitive?.doubleOrNull ?: 0.0,
            width = obj["width"]?.jsonPrimitive?.intOrNull ?: 0,
            height = obj["height"]?.jsonPrimitive?.intOrNull ?: 0
        )
        val probeArray = obj["probes"]?.jsonArray.orEmpty()
        val probes = withContext(Dispatchers.Default) {
            val out = ArrayList<HarmonyFrameProbe>(probeArray.size)
            val idsToRead = probeArray.map { item ->
                val p = item.jsonObject
                Triple(
                    p.getValue("timestampSec").jsonPrimitive.double,
                    p.getValue("width").jsonPrimitive.int to p.getValue("height").jsonPrimitive.int,
                    Uuid.parse(p.getValue("id").jsonPrimitive.content) to p.getValue("size").jsonPrimitive.int
                )
            }
            var failed: Throwable? = null
            for ((ts, dims, fileMeta) in idsToRead) {
                val (id, size) = fileMeta
                val path = "$cacheDir/cs-probe-$id.rgba"
                if (failed != null) {
                    unlink(path)
                    continue
                }
                try {
                    val rgba = readExactAndDeleteTempBytes(path, size)
                    val fingerprint = computeFrameFingerprintFromRgba(rgba, dims.first, dims.second)
                    out.add(HarmonyFrameProbe(ts, fingerprint))
                } catch (error: Throwable) {
                    failed = error
                }
            }
            failed?.let { throw it }
            out
        }
        return meta to probes
    }

    override suspend fun renderSheet(
        sourceUri: String,
        layout: ContactSheetLayout,
        timestampsSec: List<Double>,
        badges: List<String>,
        fitMode: String,
        quality: Double
    ): ByteArray {
        val cacheDir = checkNotNull(HarmonyHostBridge.paths.value).cacheDir
        val result = HarmonyHostBridge.invokeHost(buildJsonObject {
            put("action", "renderContactSheet")
            put("sourceUri", sourceUri)
            put("canvasWidth", layout.canvasWidth)
            put("canvasHeight", layout.canvasHeight)
            put("bgColor", argbToCssRgba(CONTACT_SHEET_BG_COLOR_ARGB))
            put("cellBgColor", argbToCssRgba(CONTACT_SHEET_CELL_BG_COLOR_ARGB))
            put("badgeBgColor", argbToCssRgba(CONTACT_SHEET_BADGE_BG_COLOR_ARGB))
            put("badgeBorderDefault", argbToCssRgba(CONTACT_SHEET_BADGE_BORDER_DEFAULT_ARGB))
            put("badgeBorderPrimary", argbToCssRgba(CONTACT_SHEET_BADGE_BORDER_PRIMARY_ARGB))
            put("badgeTextColor", argbToCssRgba(CONTACT_SHEET_BADGE_TEXT_COLOR_ARGB))
            put("quality", quality)
            putJsonArray("cells") {
                for (cell in layout.cells) {
                    val ts = timestampsSec.getOrNull(cell.index) ?: continue
                    addJsonObject {
                        put("timestampSec", ts)
                        put("x", cell.x)
                        put("y", cell.y)
                        put("width", cell.width)
                        put("height", cell.height)
                        put("badgeText", badges.getOrNull(cell.index).orEmpty())
                        put("isPrimary", cell.role == ContactSheetCellRole.PRIMARY)
                        put("fitMode", fitMode)
                    }
                }
            }
        })
        if (!result.ok) throw AttachmentError(result.error ?: "拼图合成失败，请重试。")
        val obj = Json.parseToJsonElement(checkNotNull(result.content)).jsonObject
        val id = Uuid.parse(obj.getValue("id").jsonPrimitive.content)
        val size = obj.getValue("size").jsonPrimitive.int
        val path = "$cacheDir/cs-out-$id.jpg"
        return withContext(Dispatchers.Default) {
            readExactAndDeleteTempBytes(path, size)
        }
    }
}

private data class SelectedSheetFrame(
    val timestampSec: Double,
    val rank: Int? = null,
    val danmakuCount: Int? = null
)

private data class HarmonyFrameCandidate(
    override val timestampSec: Double,
    override val dhash: String,
    override val meanLuma: Double,
    override val lumaStdDev: Double
) : FrameDedupeCandidate

internal suspend fun buildHarmonyContactSheet(
    request: ContactSheetRequest,
    source: HarmonyVideoSourceMeta,
    danmakuItems: List<DanmakuPeakInputItem> = emptyList(),
    host: HarmonyContactSheetHost = ArkTsContactSheetHost,
    maxBytes: Int = CONTACT_SHEET_DEFAULT_MAX_BYTES,
    targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
    qualitySteps: List<Double> = CONTACT_SHEET_DEFAULT_QUALITY_STEPS,
    gapPx: Int = CONTACT_SHEET_DEFAULT_GAP_PX,
    patchSize: Int = CONTACT_SHEET_PATCH_SIZE,
    dedupeOptions: FrameDedupeOptions = FrameDedupeOptions()
): HarmonyContactSheetResult {
    val maxFrames = (request.maxFrames ?: DEFAULT_MAX_FRAMES).coerceIn(1, 12)
    val effectiveDuration = source.durationSec
    require(effectiveDuration.isFinite() && effectiveDuration > 0.0) { "无法获取视频时长，无法生成拼图。" }
    val useHours = effectiveDuration >= 3600.0
    val aspectRatio = if (source.width > 0 && source.height > 0) {
        source.width.toDouble() / source.height.toDouble()
    } else {
        CONTACT_SHEET_DEFAULT_ASPECT_RATIO
    }

    var droppedDarkCount = 0
    var droppedDuplicateCount = 0
    var usedDedupeFallback = false
    var usedPeakFallback = false

    val selected: List<SelectedSheetFrame> = when (request.mode) {
        ContactSheetMode.STORYBOARD -> {
            val times = request.times.takeIf { it.isNotEmpty() }
                ?.map { it.coerceIn(0.0, maxOf(0.0, effectiveDuration - 0.1)) }
                ?.distinct()
                ?.take(maxFrames)
                ?: selectStoryboardTimestamps(effectiveDuration, maxFrames)
            times.map { SelectedSheetFrame(timestampSec = it) }
        }
        ContactSheetMode.PEAKS -> {
            val peakResult = selectPeakTimestamps(
                SelectPeakTimestampsOptions(
                    durationSec = effectiveDuration,
                    count = maxFrames,
                    items = danmakuItems
                )
            )
            usedPeakFallback = peakResult.usedFallback
            peakResult.items.map { item ->
                SelectedSheetFrame(
                    timestampSec = item.timeSec,
                    rank = item.rank,
                    danmakuCount = if (peakResult.usedFallback) null else item.rawCount
                )
            }
        }
        ContactSheetMode.SLIDES -> {
            val candidateCount = minOf(SLIDES_CANDIDATE_CAP, maxOf(maxFrames * 2, SLIDES_CANDIDATE_FLOOR))
            val candidatesTs = request.times.takeIf { it.isNotEmpty() }
                ?.map { it.coerceIn(0.0, maxOf(0.0, effectiveDuration - 0.1)) }
                ?.distinct()
                ?.take(SLIDES_CANDIDATE_CAP)
                ?: selectStoryboardTimestamps(effectiveDuration, candidateCount)
            val (_, probes) = host.probeFrames(source.sourceUri, candidatesTs)
            if (probes.isEmpty()) {
                throw AttachmentError("未能从视频提取有效画面，请重试。")
            }
            val dedupe = filterDistinctFrames(
                candidates = probes.map {
                    HarmonyFrameCandidate(
                        timestampSec = it.timestampSec,
                        dhash = it.fingerprint.dhash,
                        meanLuma = it.fingerprint.meanLuma,
                        lumaStdDev = it.fingerprint.lumaStdDev
                    )
                },
                options = dedupeOptions
            )
            droppedDarkCount = dedupe.darkDroppedCount
            droppedDuplicateCount = dedupe.duplicateDroppedCount
            usedDedupeFallback = dedupe.usedFallback
            dedupe.kept.take(maxFrames).map { SelectedSheetFrame(timestampSec = it.timestampSec) }
        }
    }

    if (selected.isEmpty()) {
        throw AttachmentError("没有可用于拼图的时间点，请稍后重试。")
    }

    val timestamps = selected.map { it.timestampSec }
    val badges = selected.map { frame ->
        formatContactSheetBadge(
            ContactSheetBadgeInput(
                timestampSec = frame.timestampSec,
                mode = request.mode,
                rank = frame.rank,
                danmakuCount = frame.danmakuCount,
                useHours = useHours
            )
        )
    }
    val fitMode = if (request.mode == ContactSheetMode.SLIDES) "contain" else "cover"
    val steps = qualitySteps.ifEmpty { CONTACT_SHEET_DEFAULT_QUALITY_STEPS }

    var currentWidth = alignToPatch(targetWidth, patchSize)
    var layout = planContactSheetLayout(
        ContactSheetPlanOptions(
            mode = request.mode,
            frameCount = selected.size,
            targetWidth = currentWidth,
            gapPx = gapPx,
            aspectRatio = aspectRatio,
            patchSize = patchSize
        )
    )
    var bestBytes = host.renderSheet(source.sourceUri, layout, timestamps, badges, fitMode, steps.first())

    if (bestBytes.size > maxBytes) {
        for (i in 1 until steps.size) {
            val candidate = host.renderSheet(source.sourceUri, layout, timestamps, badges, fitMode, steps[i])
            if (candidate.size < bestBytes.size) {
                bestBytes = candidate
            }
            if (candidate.size <= maxBytes) {
                break
            }
        }
    }

    if (bestBytes.size > maxBytes && currentWidth > CONTACT_SHEET_MIN_DOWNSCALED_WIDTH) {
        val reducedWidth = maxOf(
            CONTACT_SHEET_MIN_DOWNSCALED_WIDTH,
            alignToPatch(floor(currentWidth * 0.75).toInt(), patchSize)
        )
        if (reducedWidth < currentWidth) {
            currentWidth = reducedWidth
            val reducedLayout = planContactSheetLayout(
                ContactSheetPlanOptions(
                    mode = request.mode,
                    frameCount = selected.size,
                    targetWidth = currentWidth,
                    gapPx = gapPx,
                    aspectRatio = aspectRatio,
                    patchSize = patchSize
                )
            )
            val candidate = host.renderSheet(source.sourceUri, reducedLayout, timestamps, badges, fitMode, steps.last())
            if (candidate.size < bestBytes.size) {
                bestBytes = candidate
                layout = reducedLayout
            }
        }
    }

    val name = when (request.mode) {
        ContactSheetMode.SLIDES -> "slides-sheet.jpg"
        ContactSheetMode.PEAKS -> "peaks-sheet.jpg"
        ContactSheetMode.STORYBOARD -> "storyboard-sheet.jpg"
    }
    val attachment = ChatImageAttachment(
        id = Uuid.random().toString(),
        name = name,
        mime = "image/jpeg",
        dataUrl = "data:image/jpeg;base64,${Base64.encode(bestBytes)}",
        sizeBytes = bestBytes.size.toLong()
    )
    val meta = ContactSheetAttachmentMeta(
        mode = request.mode,
        layoutKind = layout.layoutKind,
        canvasWidth = layout.canvasWidth,
        canvasHeight = layout.canvasHeight,
        timestamps = timestamps,
        cellCount = selected.size,
        droppedDarkCount = droppedDarkCount,
        droppedDuplicateCount = droppedDuplicateCount,
        usedDedupeFallback = usedDedupeFallback,
        usedPeakFallback = usedPeakFallback,
        mime = "image/jpeg",
        byteSize = bestBytes.size
    )
    return HarmonyContactSheetResult(attachment = attachment, meta = meta)
}

// 仅解析 B 站 DmSegMobileReply 的字段 1 (elems) 中的字段 2 (progress ms) 与字段 7 (content)。
private fun readProtoVarint(bytes: ByteArray, start: Int, end: Int): Pair<Long, Int> {
    var pos = start
    var shift = 0
    var result = 0L
    while (pos < end && shift < 64) {
        val b = bytes[pos].toInt() and 0xFF
        pos++
        result = result or ((b and 0x7F).toLong() shl shift)
        if ((b and 0x80) == 0) return result to pos
        shift += 7
    }
    return 0L to start
}

private fun skipProtoField(bytes: ByteArray, pos: Int, end: Int, wireType: Int): Int = when (wireType) {
    0 -> readProtoVarint(bytes, pos, end).second
    1 -> if (pos + 8 <= end) pos + 8 else pos
    2 -> {
        val (len, next) = readProtoVarint(bytes, pos, end)
        if (next <= pos || len < 0L || next + len > end) pos else (next + len).toInt()
    }
    5 -> if (pos + 4 <= end) pos + 4 else pos
    else -> pos
}

internal fun decodeDanmakuPeakItemsFromProtobuf(bytes: ByteArray): List<DanmakuPeakInputItem> {
    val out = ArrayList<DanmakuPeakInputItem>()
    val end = bytes.size
    var pos = 0
    while (pos < end) {
        val (tag, afterTag) = readProtoVarint(bytes, pos, end)
        if (afterTag <= pos || tag <= 0L) break
        pos = afterTag
        val fieldNumber = (tag ushr 3).toInt()
        val wireType = (tag and 0x07L).toInt()
        if (fieldNumber == 1 && wireType == 2) {
            val (len, dataStart) = readProtoVarint(bytes, pos, end)
            if (dataStart <= pos || len < 0L || dataStart + len > end) break
            val dataEnd = (dataStart + len).toInt()
            var elemPos = dataStart
            var progressMs = 0L
            var content = ""
            while (elemPos < dataEnd) {
                val (eTag, eAfterTag) = readProtoVarint(bytes, elemPos, dataEnd)
                if (eAfterTag <= elemPos || eTag <= 0L) break
                elemPos = eAfterTag
                val eField = (eTag ushr 3).toInt()
                val eWire = (eTag and 0x07L).toInt()
                if (eField == 2 && eWire == 0) {
                    val (v, next) = readProtoVarint(bytes, elemPos, dataEnd)
                    if (next <= elemPos) break
                    progressMs = maxOf(0L, v)
                    elemPos = next
                } else if (eField == 7 && eWire == 2) {
                    val (sLen, sStart) = readProtoVarint(bytes, elemPos, dataEnd)
                    if (sStart <= elemPos || sLen < 0L || sStart + sLen > dataEnd) break
                    val sEnd = (sStart + sLen).toInt()
                    content = bytes.decodeToString(sStart, sEnd, throwOnInvalidSequence = false).trim()
                    elemPos = sEnd
                } else {
                    val next = skipProtoField(bytes, elemPos, dataEnd, eWire)
                    if (next <= elemPos) break
                    elemPos = next
                }
            }
            if (content.isNotEmpty()) {
                out.add(DanmakuPeakInputItem(timeSec = progressMs / 1000.0, content = content))
            }
            pos = dataEnd
        } else {
            val next = skipProtoField(bytes, pos, end, wireType)
            if (next <= pos) break
            pos = next
        }
    }
    return out
}

internal suspend fun fetchHarmonyDanmakuPeaks(
    cid: String,
    durationSec: Double
): List<DanmakuPeakInputItem> = coroutineScope {
    if (cid.isBlank() || !durationSec.isFinite() || durationSec <= 0.0) return@coroutineScope emptyList()
    val segCount = kotlin.math.ceil(durationSec / DANMAKU_SEGMENT_SECONDS).toInt().coerceIn(1, MAX_DANMAKU_SEGMENTS)
    val all = ArrayList<DanmakuPeakInputItem>()
    for (seg in 1..segCount) {
        currentCoroutineContext().ensureActive()
        val call = RcpCall()
        val url = "$BILI_API_ORIGIN/x/v2/dm/web/seg.so?type=1&oid=$cid&segment_index=$seg"
        try {
            call.start(this, url, "GET", mapOf("Referer" to "https://www.bilibili.com/"), null, 10_000u)
            val head = call.head.await()
            if (head.status != 200) continue
            val parts = ArrayList<ByteArray>()
            var total = 0
            while (true) {
                val chunk = call.read() ?: break
                total += chunk.size
                if (total > MAX_DANMAKU_SEG_BYTES) {
                    total = -1
                    break
                }
                parts.add(chunk)
            }
            if (total <= 0) continue
            val bytes = ByteArray(total)
            var offset = 0
            for (part in parts) {
                part.copyInto(bytes, offset)
                offset += part.size
            }
            all.addAll(decodeDanmakuPeakItemsFromProtobuf(bytes))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // 弹幕不可用时返回空列表，交由 selectPeakTimestamps 自动稀疏回退到 storyboard。
        } finally {
            call.cancel()
        }
    }
    all
}

private fun isValidBvid(bvid: String): Boolean =
    bvid.length >= 4 && bvid.startsWith("BV") && bvid.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' }

private fun isDigitsOnly(value: String): Boolean =
    value.isNotEmpty() && value.all { it in '0'..'9' }

private suspend fun resolveProgressiveMp4Url(
    clip: PublicVideo,
    biliSession: HarmonyBiliRequestSession?
): String = coroutineScope {
    if (clip.offline || !isValidBvid(clip.bvid) || !isDigitsOnly(clip.cid)) {
        throw AttachmentError("当前视频不支持在线抽帧，请改用本地视频生成拼图。")
    }
    val playUrl = "$BILI_API_ORIGIN/x/player/playurl?bvid=${clip.bvid}&cid=${clip.cid}&qn=16&fnval=1&platform=html5"
    val headers = mutableMapOf("Referer" to "https://www.bilibili.com/")
    biliSession?.cookieFor(playUrl, "GET")?.let { headers["Cookie"] = it }
    val call = RcpCall()
    try {
        call.start(this, playUrl, "GET", headers, null, 15_000u)
        val head = call.head.await()
        if (head.status != 200) {
            throw AttachmentError("获取视频流失败（HTTP ${head.status}），可改用本地视频生成拼图。")
        }
        val bodyBytes = call.readSessionBody()
        biliSession?.inspect(head.status, bodyBytes)
        val root = Json.parseToJsonElement(bodyBytes.decodeToString()).jsonObject
        val code = root["code"]?.jsonPrimitive?.intOrNull ?: -1
        if (code != 0) {
            throw AttachmentError("无法获取可抽帧视频流（$code），可改用本地视频生成拼图。")
        }
        val data = root["data"]?.jsonObject ?: throw AttachmentError("视频流信息缺失，可改用本地视频生成拼图。")
        if (data["is_preview"]?.jsonPrimitive?.booleanOrNull == true) {
            throw AttachmentError("当前视频仅提供试看流，无法在线生成完整拼图。")
        }
        val durl = data["durl"]?.jsonArray.orEmpty()
        for (item in durl) {
            val obj = item.jsonObject
            val candidate = obj.optRawString("url")
            if (candidate != null && allowedContactSheetMediaUrl(candidate)) return@coroutineScope candidate
            val backups = obj["backup_url"]?.jsonArray.orEmpty()
            for (backup in backups) {
                val backupUrl = backup.jsonPrimitive.contentOrNull
                if (backupUrl != null && allowedContactSheetMediaUrl(backupUrl)) return@coroutineScope backupUrl
            }
        }
        throw AttachmentError("未找到可用的轻量 MP4 视频流，可改用本地视频生成拼图。")
    } finally {
        call.cancel()
    }
}

internal suspend fun withDownloadedBiliVideo(
    clip: PublicVideo,
    biliSession: HarmonyBiliRequestSession?,
    block: suspend (HarmonyVideoSourceMeta) -> HarmonyContactSheetResult
): HarmonyContactSheetResult = coroutineScope {
    val cacheDir = checkNotNull(HarmonyHostBridge.paths.value).cacheDir
    val videoUrl = resolveProgressiveMp4Url(clip, biliSession)
    val tempPath = "$cacheDir/cs-video-${Uuid.random()}.mp4"
    val call = RcpCall()
    try {
        call.start(
            this, videoUrl, "GET",
            mapOf("Referer" to "https://www.bilibili.com/"),
            null, 45_000u
        )
        val head = call.head.await()
        if (head.status != 200) {
            throw AttachmentError("下载视频流失败（HTTP ${head.status}），可改用本地视频生成拼图。")
        }
        val declaredLen = head.contentLength
        if (declaredLen != null && declaredLen > MAX_CONTACT_SHEET_VIDEO_BYTES) {
            throw AttachmentError("视频体积超出 32 MB 限制，请改用本地视频生成拼图。")
        }
        val file = fopen(tempPath, "wb") ?: throw AttachmentError("无法创建视频缓存文件，请检查存储空间。")
        var total = 0L
        try {
            while (true) {
                currentCoroutineContext().ensureActive()
                val chunk = call.read() ?: break
                total += chunk.size
                if (total > MAX_CONTACT_SHEET_VIDEO_BYTES) {
                    throw AttachmentError("视频体积超出 32 MB 限制，请改用本地视频生成拼图。")
                }
                val written = chunk.usePinned { fwrite(it.addressOf(0), 1u, chunk.size.toULong(), file) }
                if (written != chunk.size.toULong()) {
                    throw AttachmentError("写入视频缓存失败，请检查存储空间。")
                }
            }
        } finally {
            fclose(file)
        }
        if (total <= 0L) throw AttachmentError("视频流内容为空，请重试或改用本地视频。")
        block(HarmonyVideoSourceMeta(sourceUri = tempPath, durationSec = clip.duration, width = 0, height = 0))
    } finally {
        call.cancel()
        unlink(tempPath)
    }
}

internal suspend fun generateVideoContactSheet(
    page: ReaderPage?,
    mode: ContactSheetMode,
    pickLocal: Boolean,
    biliSession: HarmonyBiliRequestSession? = null,
    host: HarmonyContactSheetHost = ArkTsContactSheetHost
): HarmonyContactSheetResult? {
    val request = ContactSheetRequest(mode = mode, maxFrames = DEFAULT_MAX_FRAMES)
    if (pickLocal || page == null) {
        val local = host.pickLocalVideo() ?: return null
        if (local.durationSec <= 0.0) {
            throw AttachmentError("无法读取所选视频时长，请换一个本地视频重试。")
        }
        return buildHarmonyContactSheet(request = request, source = local, host = host)
    }
    if (page.clip.duration <= 0.0) {
        throw AttachmentError("当前视频缺少时长信息，请改用本地视频生成拼图。")
    }
    val danmaku = if (mode == ContactSheetMode.PEAKS) {
        fetchHarmonyDanmakuPeaks(page.clip.cid, page.clip.duration)
    } else {
        emptyList()
    }
    return withDownloadedBiliVideo(page.clip, biliSession) { source ->
        buildHarmonyContactSheet(request = request, source = source, danmakuItems = danmaku, host = host)
    }
}
