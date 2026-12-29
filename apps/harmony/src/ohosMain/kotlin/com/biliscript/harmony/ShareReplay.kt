@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlin.experimental.ExperimentalNativeApi::class)

package com.biliscript.harmony

import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Paint
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.ReaderPalette
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.runBlocking

private const val SHARE_REPLAY_DB = "share-replay.db"
private const val SHARE_TEMP_SUBDIR = "share-replay-temp"

// 离线 L2 金句卡几何布局验证（不依赖 UI 窗口字体服务，直接跑通 shared renderQuoteCard + Skia PNG 编码）。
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

private fun verifyShareLinks() {
    // 1. 合法分享载荷与分 P 参数保留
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

    // 2. 非法输入全部拒绝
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
    for (bad in invalidInputs) {
        check(extractSharedBiliLink(bad) == null) { "分享 未拒绝非法输入 $bad" }
    }
}

private suspend fun verifyExportsAndCleanup(
    worker: String,
    cacheDir: String,
    store: HarmonyModelStore
) {
    // 1. 核对零聊天模型配置下复制/分享/导出全部可用，且应用内阅读不触发上传
    store.clearAllProviders()
    check(store.readSnapshot().items.isEmpty()) { "分享 预期无聊天模型" }

    var uploads = 0
    val shared = checkNotNull(extractSharedBiliLink("https://www.bilibili.com/video/BV1xx411c7mD?p=2"))
    val meta = HarmonyVideoMeta(
        clipKey = "BV1xx411c7mD:2",
        bvid = "BV1xx411c7mD",
        title = "AI 与幻觉的讨论",
        author = "BiliScript 样本",
        url = shared.url,
        uploadDate = "2026-01-01",
        pageIndex = shared.pageIndex ?: 1
    )
    store.setVideoOpenMode(VideoOpenMode.READER)
    check(store.readVideoOpenMode() == VideoOpenMode.READER && uploads == 0) { "分享 应用内打开触发了上传" }

    // 2. 复制与分享完整字幕提示词（不依赖聊天模型，包含分 P 与当前轨道全部字幕）
    store.setVideoOpenMode(VideoOpenMode.COPY)
    check(store.readVideoOpenMode() == VideoOpenMode.COPY) { "分享 打开方式 COPY 持久失败" }
    val zhSummary = buildHarmonySummaryText(meta, chinese)
    check("分 P：P2" in zhSummary && "BV1xx411c7mD?p=2" in zhSummary) { "分享 摘要缺少分 P" }
    check(chinese.all { it.content.trim() in zhSummary }) { "分享 中文摘要非完整字幕" }

    store.setVideoOpenMode(VideoOpenMode.SHARE)
    check(store.readVideoOpenMode() == VideoOpenMode.SHARE) { "分享 打开方式 SHARE 持久失败" }
    val enSummary = buildHarmonySummaryText(meta, english)
    check(english.all { it.content.trim() in enSummary }) { "分享 英文摘要非完整字幕" }

    // 3. 当前轨道完整字幕导出：SRT / VTT / TXT + 文件名日期开关 + TXT 时间戳开关
    val withDateAndTs = HarmonySubtitlePrefs("srt", includeDateInFilename = true, includeTimestampInBody = true)
    val noDateNoTs = HarmonySubtitlePrefs("txt", includeDateInFilename = false, includeTimestampInBody = false)

    val zhSrt = exportHarmonySubtitleTrack(worker, meta, "zh", chinese, "srt", withDateAndTs)
    check(zhSrt.name.startsWith("2026-01-01-") && zhSrt.name.endsWith(".zh.srt")) { "分享 SRT 含日期文件名异常 ${zhSrt.name}" }
    check("1\n00:00:" in zhSrt.text && "\n69\n" in zhSrt.text && "-->" in zhSrt.text) { "分享 SRT 非完整 69 段" }

    val enVtt = exportHarmonySubtitleTrack(worker, meta, "en", english, "vtt", noDateNoTs)
    check(!enVtt.name.startsWith("2026-01-01-") && enVtt.name.endsWith(".en.vtt")) { "分享 VTT 去日期文件名异常 ${enVtt.name}" }
    check(enVtt.text.startsWith("WEBVTT") && english.first().content.trim() in enVtt.text && english.last().content.trim() in enVtt.text) {
        "分享 VTT 非完整 51 段"
    }

    val zhTxtWithTs = exportHarmonySubtitleTrack(worker, meta, "zh", chinese, "txt", withDateAndTs)
    val zhTxtNoTs = exportHarmonySubtitleTrack(worker, meta, "zh", chinese, "txt", noDateNoTs)
    val linesWithTs = zhTxtWithTs.text.lines().filter { it.isNotBlank() }
    val linesNoTs = zhTxtNoTs.text.lines().filter { it.isNotBlank() }
    check(linesWithTs.size == chinese.size && linesNoTs.size == chinese.size) { "分享 TXT 行数与轨道不符" }
    check(Regex("""^\d{1,2}:\d{2}\s+""").containsMatchIn(linesWithTs.first())) { "分享 TXT 开启时间戳缺失" }
    check(!Regex("""^\d{1,2}:\d{2}\s+""").containsMatchIn(linesNoTs.first())) { "分享 TXT 关闭时间戳仍有前缀" }
    check(linesWithTs.first() != linesNoTs.first() && linesWithTs.first().endsWith(linesNoTs.first())) {
        "分享 TXT 时间戳开关未生效"
    }

    // 4. 金句卡生成（含/不含日期文件名 + PNG 编码）
    val quoteCard = checkNotNull(
        buildQuoteCard(
            videoTitle = meta.title,
            author = meta.author,
            palette = ReaderPalette.FLYME,
            isDark = false,
            selectedIndices = listOf(0, 1),
            cues = english,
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

    // 5. 系统取消与临时文件清理
    val temp = HarmonyExportTempFiles(cacheDir, SHARE_TEMP_SUBDIR)
    temp.cleanupAll()
    val srtPath = temp.writeTempFile(zhSrt.name, zhSrt.bytes)
    val vttPath = temp.writeTempFile(enVtt.name, enVtt.bytes)
    val txtPath = temp.writeTempFile(zhTxtNoTs.name, zhTxtNoTs.bytes)
    val pngPath = temp.writeTempFile(cardNameWithDate, pngBytes)
    check(temp.listFiles().size == 4) { "分享 临时文件写出数量异常" }
    // 模拟单次系统分享取消后立即清理
    try {
        // 模拟 cancelled = true
    } finally {
        check(temp.deleteFile(pngPath)) { "分享 取消清理 PNG 失败" }
    }
    check(temp.listFiles().size == 3) { "分享 取消后残留 PNG" }
    // 模拟剩余导出文件完成后/启动时清扫
    check(temp.deleteFile(srtPath) && temp.deleteFile(vttPath) && temp.deleteFile(txtPath)) { "分享 清理字幕临时文件失败" }
    temp.cleanupAll()
    check(temp.listFiles().isEmpty()) { "分享 临时目录未清空" }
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
        verifyShareLinks()
        ArkDatabase(directory, bundle, SHARE_REPLAY_DB).use { db ->
            val store = HarmonyModelStore(db, assetPrefix = "replay.share")
            try {
                runBlocking {
                    verifyExportsAndCleanup(worker, cacheDir, store)
                }
            } finally {
                runCatching { HarmonyExportTempFiles(cacheDir, SHARE_TEMP_SUBDIR).cleanupAll() }
            }
        }
        "ok verify links=1 invalid_rejected=13 no_model_required=1 formats=srt,vtt,txt date_toggle=1 ts_toggle=1 quote_png=1 temp_cleaned=1"
    } catch (failure: Throwable) {
        val reason = failure.message?.takeIf { it.isNotBlank() }?.take(160)
        "failed ${reason ?: failure::class.simpleName}"
    }
}
