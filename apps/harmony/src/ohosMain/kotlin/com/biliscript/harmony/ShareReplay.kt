@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Paint
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.ReaderPalette
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import platform.posix.fclose
import platform.posix.fopen
import platform.posix.fread

private const val SHARE_REPLAY_DB = "share-export-replay.db"

// 后台线程没有窗口字体服务，文字排版由阅读页预览验收。
private class OffscreenQuoteText : QuoteCardText {
    override fun paragraph(
        text: String, face: QuoteCardFace, width: Int, lineSpacing: Float, maxLines: Int
    ): QuoteCardBlock {
        val lineHeight = (face.sizePx * lineSpacing).toInt().coerceAtLeast(24)
        val charsPerLine = (width / (face.sizePx * 0.6f)).toInt().coerceAtLeast(8)
        val lines = ((text.length + charsPerLine - 1) / charsPerLine).coerceIn(1, maxLines)
        val blockHeight = lines * lineHeight
        val paint = Paint().apply { color = face.color }
        return QuoteCardBlock(blockHeight) { canvas: Canvas, left: Float, top: Float ->
            canvas.drawRect(left, top + 4f, left + width * 0.7f, top + blockHeight - 4f, paint)
        }
    }

    override fun line(text: String, face: QuoteCardFace): QuoteCardLine {
        val width = (text.length * face.sizePx * 0.55f).coerceAtLeast(40f)
        val ascent = -face.sizePx * 0.8f
        val descent = face.sizePx * 0.2f
        val paint = Paint().apply { color = face.color }
        return QuoteCardLine(width, ascent, descent) { canvas: Canvas, left: Float, baseline: Float ->
            canvas.drawRect(left, baseline + ascent, left + width, baseline + descent, paint)
        }
    }
}

private fun verifyShareLinks(): Int {
    val p2 = checkNotNull(extractSharedBiliLink("【AI 与幻觉】-哔哩哔哩 https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333")) {
        "分享 标准分 P 提取失败"
    }
    check(p2.url == "https://www.bilibili.com/video/BV1xx411c7mD?p=2" && p2.pageIndex == 2) {
        "分享 标准分 P 保留异常 ${p2.url}"
    }

    val mobileAv = checkNotNull(extractSharedBiliLink("看这个 m.bilibili.com/video/av42?p=3，很不错")) {
        "分享 移动站 av 分 P 失败"
    }
    check(mobileAv.url == "https://www.bilibili.com/video/av42?p=3" && mobileAv.pageIndex == 3) {
        "分享 av 分 P 异常 ${mobileAv.url}"
    }

    val bareBv = checkNotNull(extractSharedBiliLink("推荐 BV1xx411c7mD?p=4")) { "分享 裸 BV 分 P 失败" }
    check(bareBv.url == "https://www.bilibili.com/video/BV1xx411c7mD?p=4" && bareBv.pageIndex == 4) {
        "分享 裸 BV 分 P 异常"
    }

    val watchLater = checkNotNull(
        extractSharedBiliLink("https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD&p=5&oid=99")
    ) { "分享 稍后再看单集提取失败" }
    check(watchLater.url == "https://www.bilibili.com/video/BV1xx411c7mD?p=5" && watchLater.pageIndex == 5) {
        "分享 稍后再看分 P 异常"
    }

    val shortLink = checkNotNull(extractSharedBiliLink("【av42】-哔哩哔哩 https://b23.tv/abc123。")) {
        "分享 短链提取失败"
    }
    check(shortLink.url == "https://b23.tv/abc123" && shortLink.kind == SharedLinkKind.SHORT_LINK) {
        "分享 短链结果异常"
    }

    val invalidInputs = listOf(
        "",
        "   ",
        "一段没有链接的普通文字",
        "https://b23.tv.example.org/av42",
        "https://bilibili.com.evil.test/video/BV1xx411c7mD",
        "https://example.org/?next=https://www.bilibili.com/video/BV1xx411c7mD",
        "https://www.bilibili.com/video/BV1xx411c7mD?p=0",
        "https://www.bilibili.com/video/BV1xx411c7mD?p=-2",
        "https://www.bilibili.com/video/BV1xx411c7mD?p=abc",
        "BV1xx411c7mD?p=0",
        "ftp://b23.tv/xyz",
        "https://user@www.bilibili.com/video/BV1xx411c7mD",
        "https://www.bilibili.com/list/watchlater"
    )
    check(invalidInputs.none { extractSharedBiliLink(it) != null }) { "分享 接受了非法输入" }
    return invalidInputs.size
}

private fun checkExportBytes(path: String, expected: ByteArray) {
    val file = checkNotNull(fopen(path, "rb")) { "无法读取分享中的临时文件" }
    try {
        val content = ByteArray(expected.size + 1)
        val n = content.usePinned { fread(it.addressOf(0), 1u, content.size.toULong(), file) }
        check(n == expected.size.toULong() && content.copyOf(expected.size).contentEquals(expected)) {
            "系统分享收到的临时文件内容不完整"
        }
    } finally {
        fclose(file)
    }
}

private suspend fun verifyShareCancellation(cacheDir: String, name: String, png: ByteArray) = coroutineScope {
    val files = HarmonyExportTempFiles(cacheDir)
    check(files.listFiles().isEmpty()) { "启动后仍有导出文件残留" }
    // 分享面板等待系统回调时，读取实际交付给 ShareKit 的文件。
    val share = async(start = CoroutineStart.UNDISPATCHED) {
        HarmonyHostBridge.shareBytesAsTempFile(name, png, "image/png", "字幕金句卡")
    }
    check(files.listFiles() == listOf(name)) { "系统分享未保留金句卡文件" }
    checkExportBytes("${files.rootDir}/$name", png)
    val result = withTimeout(60_000) { share.await() }
    check(result.ok && result.cancelled) { "系统分享未返回取消结果" }
    check(files.listFiles().isEmpty()) { "系统取消后仍有导出文件残留" }
}

private suspend fun verifyExportsAndCleanup(
    worker: String, cacheDir: String, segments: COpaquePointer, db: ArkDatabase
): String = coroutineScope {
    val store = HarmonyModelStore(db, assetPrefix = "replay.share")
    store.clearAllProviders()
    check(store.readSnapshot().items.isEmpty()) { "分享 预期无聊天模型" }

    val bvid = sampleClip.split('|')[1]
    val shared = checkNotNull(extractSharedBiliLink("https://www.bilibili.com/video/$bvid?p=2"))
    store.setVideoOpenMode(VideoOpenMode.READER)
    check(store.readVideoOpenMode() == VideoOpenMode.READER) { "分享 打开方式 READER 持久失败" }
    var reads = 0
    var uploads = 0
    val column = checkNotNull(extractSharedBiliLink("分享专栏 https://www.bilibili.com/read/cv42?from=share"))
    check(column.kind == SharedLinkKind.ARTICLE)
    ReaderVm().use { vm ->
        val session = PublicReadingSession(
            link = column.url, vm = vm, segments = segments, fixture = true, scope = this,
            archive = ArkVideoArchive(db), workerSource = worker,
            observeRequest = { method, hasBody -> if (method == "GET" && !hasBody) reads++ else uploads++ }
        )
        try {
            val article = checkNotNull(session.resolveRedirect()) { "分享专栏未进入图文阅读" }
            check(session.video == null && article.kind == "opus" && article.id == "1123456789012345678")
            check(article.text.contains("图文阅读样本") && article.images.single().endsWith("/test.jpg"))
            check(article.comments.first().contains("置顶说明") && article.comments.last().contains("新版勘误"))
        } finally {
            session.close()
        }
    }
    val video = ReaderVm().use { vm ->
        val session = PublicReadingSession(
            link = shared.url, vm = vm, segments = segments, fixture = true, scope = this,
            archive = ArkVideoArchive(db), workerSource = worker,
            observeRequest = { method, hasBody ->
                if (method == "GET" && !hasBody) reads++ else uploads++
            }
        )
        try {
            val opened = session.prepare { null }
            check(opened.pageIndex == 2 && opened.bvid == bvid && !opened.offline) { "分享 打开分 P 异常" }
            check(opened.choices.first().language == "ai-zh") { "分享 中文首选字幕异常" }
            val summary = checkNotNull(session.loadOfficialSummary()) { "视频缺少官方摘要" }
            check(summary.summary == "官方摘要样本" && summary.chapters.single().timeSec == 9.0)
            val parts = session.searchParts(PartSearchRequest("中文第2段", "video"))
            check(parts.map { it.status } == listOf("covered", "covered", "no-subtitles", "failed"))
            check(parts[0].entry.pageIndex == 1 && parts[0].hits.single().from == 2.506)
            check(parts[1].source == "cache" && parts[1].hits.single().after == "中文第3段")
            session.loadTrack(opened.choices.single { it.language == "ai-en" }.id)
            opened
        } finally {
            session.close()
        }
    }
    check(reads > 0 && uploads == 0) { "分享 应用内打开或切轨请求异常 reads=$reads uploads=$uploads" }
    val zh = video.choices.first()
    val en = video.track(video.choices.single { it.language == "ai-en" }.id)
    val meta = video.toMeta().copy(uploadDate = "2026-01-01")
    val zhText = chinese.map { it.content.trim() }
    val enText = english.map { it.content.trim() }

    store.setVideoOpenMode(VideoOpenMode.COPY)
    check(store.readVideoOpenMode() == VideoOpenMode.COPY) { "分享 打开方式 COPY 持久失败" }
    val zhSummary = buildHarmonySummaryText(meta, zh.cues)
    check("分 P：P2" in zhSummary && "视频链接：${meta.url}" in zhSummary && "?p=2" in meta.url) { "分享 摘要缺少分 P" }
    check(zhText.all { it in zhSummary }) { "分享 中文摘要非完整字幕" }

    store.setVideoOpenMode(VideoOpenMode.SHARE)
    check(store.readVideoOpenMode() == VideoOpenMode.SHARE) { "分享 打开方式 SHARE 持久失败" }
    val enSummary = buildHarmonySummaryText(meta, en.cues)
    check(enText.all { it in enSummary }) { "分享 英文摘要非完整字幕" }

    val withDateAndTs = HarmonySubtitlePrefs("srt", includeDateInFilename = true, includeTimestampInBody = true)
    val noDateNoTs = HarmonySubtitlePrefs("txt", includeDateInFilename = false, includeTimestampInBody = false)

    val zhSrt = exportHarmonySubtitleTrack(worker, meta, zh.language, zh.cues, "srt", withDateAndTs)
    check(zhSrt.name == "2026-01-01-${meta.title}.ai-zh.srt") { "分享 SRT 含日期文件名异常 ${zhSrt.name}" }
    val srt = zhSrt.bytes.decodeToString().split("\n\n")
    check(srt.map { it.substringAfterLast('\n') } == zhText && srt[1].startsWith("2\n00:00:09,486 --> ")) {
        "分享 SRT 轨道、时间戳或完整内容错误"
    }

    val enVtt = exportHarmonySubtitleTrack(worker, meta, en.language, en.cues, "vtt", noDateNoTs)
    check(enVtt.name == "${meta.title}.ai-en.vtt") { "分享 VTT 去日期文件名异常 ${enVtt.name}" }
    val vtt = enVtt.bytes.decodeToString().split("\n\n")
    check(vtt.first() == "WEBVTT" && vtt.drop(1).map { it.substringAfterLast('\n') } == enText &&
        vtt[2].startsWith("00:00:09.486 --> ")) {
        "分享 VTT 轨道、时间戳或完整内容错误"
    }

    val zhTxtWithTs = exportHarmonySubtitleTrack(worker, meta, zh.language, zh.cues, "txt", withDateAndTs)
    val zhTxtNoTs = exportHarmonySubtitleTrack(worker, meta, zh.language, zh.cues, "txt", noDateNoTs)
    check(zhTxtWithTs.bytes.decodeToString().lines() == chinese.map { "${formatTimestampSeconds(it.from)} ${it.content.trim()}" }) {
        "分享 TXT 含时间戳的完整内容错误"
    }
    check(zhTxtNoTs.bytes.decodeToString().lines() == zhText && zhTxtNoTs.name == "${meta.title}.ai-zh.txt") {
        "分享 TXT 无时间戳的完整内容或文件名错误"
    }

    val quoteCard = checkNotNull(
        buildQuoteCard(
            videoTitle = meta.title,
            author = meta.author,
            palette = ReaderPalette.FLYME,
            isDark = false,
            selectedIndices = listOf(0, 1),
            cues = en.cues,
            endTime = { it.endTime() }
        )
    ) { "分享 金句卡构造失败" }
    val cardNameWithDate = quoteCardFileName(meta.title, meta.uploadDate, quoteCard.startSec, true, harmonyLocalDate())
    val cardNameNoDate = quoteCardFileName(meta.title, meta.uploadDate, quoteCard.startSec, false, harmonyLocalDate())
    check(cardNameWithDate.startsWith("2026-01-01-") && cardNameWithDate.endsWith(".png")) { "分享 金句卡含日期名异常" }
    check(!cardNameNoDate.startsWith("2026-01-01-") && cardNameNoDate.endsWith(".png")) { "分享 金句卡去日期名异常" }
    val bitmap = renderQuoteCard(quoteCard.spec, OffscreenQuoteText())
    check(bitmap.width == QUOTE_CARD_EXPORT_WIDTH_PX && bitmap.height > 0) { "分享 金句卡尺寸异常" }
    val pngBytes = encodeHarmonyQuoteCardPng(bitmap)
    val pngMagic = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    check(pngBytes.size > 512 && pngBytes.copyOfRange(0, 8).contentEquals(pngMagic)) { "分享 金句卡 PNG 编码无效" }

    verifyShareCancellation(cacheDir, cardNameWithDate, pngBytes)
    "reads=$reads uploads=$uploads cancelled=1"
}

@CName("ReplayShare")
fun replayShare(
    segments: COpaquePointer,
    worker: String,
    cacheDir: String,
    directory: String,
    bundle: String
): String {
    harmonyRegisterSegments(segments)
    return try {
        val rejected = verifyShareLinks()
        val evidence = ArkDatabase(directory, bundle, SHARE_REPLAY_DB).use { db ->
            runBlocking { verifyExportsAndCleanup(worker, cacheDir, segments, db) }
        }
        "ok verify links=1 invalid_rejected=$rejected no_model_required=1 formats=srt,vtt,txt " +
            "date_toggle=1 ts_toggle=1 quote_png=1 temp_cleaned=1 $evidence"
    } catch (failure: Throwable) {
        val reason = failure.message?.takeIf { it.isNotBlank() }?.take(160)
        "failed ${reason ?: failure::class.simpleName}"
    }
}
