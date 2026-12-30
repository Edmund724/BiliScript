package com.biliscript.android.ui.chat

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import com.biliscript.android.ProgressiveMediaSource
import com.biliscript.android.ReaderHost
import com.biliscript.android.isMediaCdn
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.reader.CONTACT_SHEET_DEFAULT_WIDTH
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.PeakTimestampItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import kotlin.math.roundToLong

private val EPISODE_KEY_RE = Regex("""^(pgc|cheese)~([1-9]\d*)$""")
private const val FRAME_DECODE_MAX_WIDTH = 640
private const val FRAME_DECODE_MAX_HEIGHT = 360

internal object VideoFrameExtractor {
    /**
     * 构造 B 站低码率渐进式 MP4 播放地址请求 URL（`fnval=1&qn=16`），
     * 优先匹配 Android 原生 `MediaMetadataRetriever` 的 Range 随机寻址能力。
     */
    fun buildPlayUrlRequest(bvid: String, cid: Long, aid: Long = 0L): String {
        val cleanBvid = bvid.trim()
        require(cleanBvid.isNotEmpty() && cid > 0L) { "未找到视频或分 P，请重新打开视频。" }
        val episode = EPISODE_KEY_RE.matchEntire(cleanBvid)
        if (episode == null) {
            val encodedBvid = URLEncoder.encode(cleanBvid, Charsets.UTF_8.name())
            return "https://api.bilibili.com/x/player/playurl?bvid=$encodedBvid&cid=$cid&qn=16&fnval=1"
        }
        val kind = episode.groupValues[1]
        val epId = episode.groupValues[2]
        return if (kind == "cheese") {
            require(aid > 0L) { "缺少课程编号，请重新打开课程。" }
            "https://api.bilibili.com/pugv/player/web/playurl?ep_id=$epId&avid=$aid&cid=$cid&qn=16&fnval=1"
        } else {
            "https://api.bilibili.com/pgc/player/web/playurl?ep_id=$epId&cid=$cid&qn=16&fnval=1"
        }
    }

    /**
     * 从 B 站 playurl JSON 中筛选安全的 HTTPS 媒体 CDN 地址。
     * 优先选择 `durl` 渐进式 MP4，缺失时回退到低码率 H.264/AVC DASH 视频轨。
     */
    fun selectPlayableVideoUrls(json: JSONObject): List<String> {
        require(json.optInt("code", -1) == 0) {
            "无法获取视频流地址，请确认视频可正常播放后重试。"
        }
        val data = json.optJSONObject("data") ?: json.optJSONObject("result")
        val info = data?.optJSONObject("video_info") ?: data
        val previewFlag = listOfNotNull(json, data, info).any { item ->
            item.optBoolean("is_preview", false) || item.optInt("is_preview", 0) == 1
        }
        require(!previewFlag) { "当前视频仅提供试看，请取得完整播放权限后重试。" }

        val urls = LinkedHashSet<String>()
        info?.optJSONArray("durl")?.let { durl ->
            for (i in 0 until durl.length()) {
                val entry = durl.optJSONObject(i) ?: continue
                addSafeCdnUrl(urls, entry.optString("url"))
                addSafeCdnUrls(urls, entry.optJSONArray("backup_url"))
                addSafeCdnUrls(urls, entry.optJSONArray("backupUrl"))
            }
        }
        if (urls.isNotEmpty()) return urls.toList()

        val dashVideos = info?.optJSONObject("dash")?.optJSONArray("video") ?: return emptyList()
        data class DashCandidate(val bandwidth: Long, val urls: List<String>)
        val candidates = ArrayList<DashCandidate>()
        for (i in 0 until dashVideos.length()) {
            val track = dashVideos.optJSONObject(i) ?: continue
            val codecs = track.optString("codecs").lowercase()
            val codecId = track.optInt("codecid", 0)
            if (codecId != 7 && !codecs.startsWith("avc")) continue
            val trackUrls = LinkedHashSet<String>()
            addSafeCdnUrl(trackUrls, track.optString("baseUrl"))
            addSafeCdnUrl(trackUrls, track.optString("base_url"))
            addSafeCdnUrls(trackUrls, track.optJSONArray("backupUrl"))
            addSafeCdnUrls(trackUrls, track.optJSONArray("backup_url"))
            if (trackUrls.isEmpty()) continue
            val bw = track.optLong("bandwidth", Long.MAX_VALUE).takeIf { it > 0L } ?: Long.MAX_VALUE
            candidates.add(DashCandidate(bw, trackUrls.toList()))
        }
        candidates.sortBy { it.bandwidth }
        for (candidate in candidates) {
            urls.addAll(candidate.urls)
        }
        return urls.toList()
    }

    suspend fun extractFramesFromUri(
        context: Context,
        uri: Uri,
        timestampsSec: List<Double>,
        exactSeek: Boolean = false,
        maxWidth: Int = FRAME_DECODE_MAX_WIDTH,
        maxHeight: Int = FRAME_DECODE_MAX_HEIGHT
    ): List<ContactSheetFrameInput> = withContext(Dispatchers.IO) {
        if (timestampsSec.isEmpty()) return@withContext emptyList()
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, uri)
            retrieveFrames(retriever, timestampsSec, emptyMap(), exactSeek, maxWidth, maxHeight)
        } finally {
            val _ = runCatching { retriever.release() }
        }
    }

    suspend fun buildContactSheetFromClip(
        host: ReaderHost,
        clip: VideoClip,
        mode: ContactSheetMode,
        danmakuDigest: JSONObject? = null,
        maxFrames: Int = CONTACT_SHEET_DEFAULT_MAX_FRAMES,
        explicitTimes: List<Double> = emptyList(),
        targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
        preferredMime: ContactSheetOutputMime = ContactSheetOutputMime.JPEG
    ): Result<RenderedContactSheet> = withContext(Dispatchers.IO) {
        try {
            require(clip.site == "bilibili") { "当前仅支持为 B 站视频生成拼图。" }
            val resolved = FrameProbe.resolveContactSheetTimestamps(
                mode = mode,
                durationSec = clip.durationSec,
                maxFrames = maxFrames,
                danmakuDigest = danmakuDigest,
                explicitTimes = explicitTimes
            )
            require(resolved.timestamps.isNotEmpty()) { "缺少视频时长或有效采样时间点，无法生成拼图。" }

            val playUrlEndpoint = buildPlayUrlRequest(clip.bvid, clip.cid, clip.aid)
            val playUrlJson = host.http.fetchBiliJson(playUrlEndpoint, referrer = clip.url)
            val videoUrls = selectPlayableVideoUrls(playUrlJson)
            check(videoUrls.isNotEmpty()) { "未找到可用于抽帧的视频流地址，请稍后重试。" }

            val exactSeek = mode == ContactSheetMode.SLIDES
            var lastError: Throwable? = null
            var extracted: List<ContactSheetFrameInput> = emptyList()
            for (url in videoUrls) {
                currentCoroutineContext().ensureActive()
                try {
                    extracted = extractFramesFromMediaUrl(
                        host = host,
                        url = url,
                        timestampsSec = resolved.timestamps,
                        peakItemsByTimestamp = resolved.peakItemsByTimestamp,
                        exactSeek = exactSeek
                    )
                    if (extracted.isNotEmpty()) break
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (err: Throwable) {
                    lastError = err
                }
            }
            if (extracted.isEmpty()) {
                throw lastError ?: IllegalStateException("未能从视频流提取到有效画面，请重试或改用手动选图。")
            }

            try {
                val rendered = ContactSheetRenderer.render(
                    frames = extracted,
                    options = ContactSheetRenderOptions(
                        mode = mode,
                        targetWidth = targetWidth,
                        preferredMime = preferredMime,
                        maxKeptFrames = maxFrames.coerceIn(1, CONTACT_SHEET_MAX_FRAMES_LIMIT),
                        usedPeakFallback = resolved.usedPeakFallback,
                        useHours = clip.durationSec >= 3600.0
                    )
                )
                Result.success(rendered)
            } finally {
                for (frame in extracted) {
                    if (!frame.bitmap.isRecycled) frame.bitmap.recycle()
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            Result.failure(error)
        }
    }

    suspend fun buildContactSheetFromAttachments(
        attachments: List<ChatImageAttachment>,
        mode: ContactSheetMode = ContactSheetMode.SLIDES,
        targetWidth: Int = CONTACT_SHEET_DEFAULT_WIDTH,
        preferredMime: ContactSheetOutputMime = ContactSheetOutputMime.JPEG
    ): Result<RenderedContactSheet> = withContext(Dispatchers.IO) {
        val decoded = ArrayList<ContactSheetFrameInput>(attachments.size)
        try {
            require(attachments.size >= 2) { "至少需要 2 张图片才能合成为拼图。" }
            for ((index, attachment) in attachments.withIndex()) {
                currentCoroutineContext().ensureActive()
                val bitmap = ImageWebpCompressor.decodeDataUrlToBitmap(attachment.dataUrl, maxEdgePx = 1280)
                    ?: continue
                decoded.add(
                    ContactSheetFrameInput(
                        bitmap = bitmap,
                        timestampSec = index.toDouble(),
                        rank = if (mode == ContactSheetMode.PEAKS) index + 1 else null
                    )
                )
            }
            check(decoded.isNotEmpty()) { "已选图片解码失败，无法生成拼图。" }
            val sheet = ContactSheetRenderer.render(
                frames = decoded,
                options = ContactSheetRenderOptions(
                    mode = mode,
                    fitMode = ContactSheetFitMode.CONTAIN,
                    targetWidth = targetWidth,
                    preferredMime = preferredMime,
                    filterDarkFrames = false
                )
            )
            Result.success(sheet)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            Result.failure(error)
        } finally {
            for (frame in decoded) {
                if (!frame.bitmap.isRecycled) frame.bitmap.recycle()
            }
        }
    }

    private suspend fun extractFramesFromMediaUrl(
        host: ReaderHost,
        url: String,
        timestampsSec: List<Double>,
        peakItemsByTimestamp: Map<Double, PeakTimestampItem>,
        exactSeek: Boolean
    ): List<ContactSheetFrameInput> {
        val source = ProgressiveMediaSource(host.http, url)
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(source)
            retrieveFrames(
                retriever = retriever,
                timestampsSec = timestampsSec,
                peakItemsByTimestamp = peakItemsByTimestamp,
                exactSeek = exactSeek,
                maxWidth = FRAME_DECODE_MAX_WIDTH,
                maxHeight = FRAME_DECODE_MAX_HEIGHT
            )
        } finally {
            val _ = runCatching { retriever.release() }
            source.close()
        }
    }

    private suspend fun retrieveFrames(
        retriever: MediaMetadataRetriever,
        timestampsSec: List<Double>,
        peakItemsByTimestamp: Map<Double, PeakTimestampItem>,
        exactSeek: Boolean,
        maxWidth: Int,
        maxHeight: Int
    ): List<ContactSheetFrameInput> {
        val frames = ArrayList<ContactSheetFrameInput>(timestampsSec.size)
        val primaryOption = if (exactSeek) {
            MediaMetadataRetriever.OPTION_CLOSEST
        } else {
            MediaMetadataRetriever.OPTION_CLOSEST_SYNC
        }
        try {
            for (timeSec in timestampsSec) {
                currentCoroutineContext().ensureActive()
                val timeUs = (timeSec * 1_000_000.0).roundToLong().coerceAtLeast(0L)
                val bitmap = retriever.getScaledFrameAtTime(timeUs, primaryOption, maxWidth, maxHeight)
                    ?: if (exactSeek) {
                        retriever.getScaledFrameAtTime(
                            timeUs,
                            MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                            maxWidth,
                            maxHeight
                        )
                    } else {
                        null
                    }
                    ?: continue
                val peak = peakItemsByTimestamp[timeSec]
                frames.add(
                    ContactSheetFrameInput(
                        bitmap = bitmap,
                        timestampSec = timeSec,
                        rank = peak?.rank,
                        danmakuCount = peak?.rawCount?.takeIf { it > 0 }
                    )
                )
            }
            return frames
        } catch (error: Throwable) {
            for (frame in frames) {
                if (!frame.bitmap.isRecycled) frame.bitmap.recycle()
            }
            throw error
        }
    }

    private fun addSafeCdnUrl(out: MutableSet<String>, raw: String?) {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return
        val parsed = trimmed.toHttpUrlOrNull() ?: return
        if (parsed.isHttps && parsed.isMediaCdn()) {
            out.add(parsed.toString())
        }
    }

    private fun addSafeCdnUrls(out: MutableSet<String>, array: JSONArray?) {
        if (array == null) return
        for (i in 0 until array.length()) {
            addSafeCdnUrl(out, array.optString(i))
        }
    }
}
