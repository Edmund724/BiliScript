package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asSkiaBitmap
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextPainter
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.*
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.theme.BiliScriptTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image

internal enum class QuoteCardAction { SHARE, SAVE_AS }

internal val LocalQuoteCardExport = staticCompositionLocalOf<
    (suspend (name: String, bytes: ByteArray, action: QuoteCardAction) -> Unit)?
> { null }

internal expect fun localQuoteDate(): String

internal fun encodeQuoteCard(bitmap: ImageBitmap): ByteArray {
    val image = Image.makeFromBitmap(bitmap.asSkiaBitmap())
    try {
        val data = checkNotNull(image.encodeToData(EncodedImageFormat.PNG))
        try {
            return data.bytes
        } finally {
            data.close()
        }
    } finally {
        image.close()
    }
}

@Composable
internal fun rememberQuoteCardAction(
    video: Video, display: Transcript, quote: SubtitleQuoteDraft, uploadDate: String
): (() -> Unit)? {
    val export = LocalQuoteCardExport.current ?: return null
    if (quote.clipKey != video.clipKey) return null
    val palette = BiliScriptTheme.palette
    val dark = BiliScriptTheme.isDark
    val card = remember(video, display, quote.cueIndices, palette, dark) {
        buildQuoteCard(video.title, video.author, palette, dark, quote.cueIndices, display.cues, Cue::end)
    } ?: return null
    var open by remember(video.clipKey, display.code, display.translatedTo, quote.cueIndices) { mutableStateOf(false) }
    if (open) key(card) {
        val includeDate = LocalSubtitlePreferences.current.includeDateInFilename
        val name = remember(card, uploadDate, includeDate) {
            quoteCardFileName(video.title, uploadDate, card.startSec, includeDate, localQuoteDate())
        }
        AppleQuoteCardDialog(card.spec, name, export, onDismiss = { open = false })
    }
    return { open = true }
}

@Composable
private fun AppleQuoteCardDialog(
    spec: QuoteCardSpec, fileName: String, export: suspend (String, ByteArray, QuoteCardAction) -> Unit,
    onDismiss: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val measurer = rememberTextMeasurer(cacheSize = 0)
    var preview by remember { mutableStateOf<ImageBitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(spec, measurer) {
        try {
            preview = withContext(Dispatchers.Default) { renderQuoteCard(spec, AppleQuoteText(measurer)) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法生成金句卡，请缩短选段后重试。"
        }
    }

    fun send(action: QuoteCardAction) {
        val bitmap = preview ?: return
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val bytes = withContext(Dispatchers.Default) { encodeQuoteCard(bitmap) }
                export(fileName, bytes, action)
                onDismiss()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = when (action) {
                    QuoteCardAction.SHARE -> "无法调起系统分享，请稍后重试。"
                    QuoteCardAction.SAVE_AS -> "无法保存金句卡，请稍后重试。"
                }
            } finally {
                busy = false
            }
        }
    }

    QuoteCardPreviewDialog(
        preview = preview, busy = busy, error = error,
        onShare = { send(QuoteCardAction.SHARE) },
        onSaveAs = { send(QuoteCardAction.SAVE_AS) },
        onSaveGallery = null,
        onDismiss = onDismiss
    )
}

internal class AppleQuoteText(private val measurer: TextMeasurer) : QuoteCardText {
    // 图片使用固定像素坐标，系统字体缩放只影响外层对话框。
    private fun measure(
        text: String, face: QuoteCardFace, constraints: Constraints, lineSpacing: TextUnit, maxLines: Int
    ): TextLayoutResult = measurer.measure(
        text = text,
        style = TextStyle(
            color = face.color,
            fontSize = face.sizePx.sp,
            fontFamily = if (face.serif) FontFamily.Serif else FontFamily.SansSerif,
            fontWeight = if (face.bold) FontWeight.Bold else FontWeight.Normal,
            fontFeatureSettings = if (face.tabular) "tnum" else null,
            letterSpacing = face.letterSpacing.em,
            lineHeight = lineSpacing,
            lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Top, LineHeightStyle.Trim.LastLineBottom)
        ),
        constraints = constraints,
        maxLines = maxLines,
        density = Density(1f),
        layoutDirection = LayoutDirection.Ltr
    )

    private fun TextLayoutResult.draw(canvas: Canvas, left: Float, top: Float) {
        canvas.save()
        canvas.translate(left, top)
        TextPainter.paint(canvas, this)
        canvas.restore()
    }

    override fun paragraph(
        text: String, face: QuoteCardFace, width: Int, lineSpacing: Float, maxLines: Int
    ): QuoteCardBlock {
        val layout = measure(text, face, Constraints(maxWidth = width), lineSpacing.em, maxLines)
        return QuoteCardBlock(layout.size.height) { canvas, left, top -> layout.draw(canvas, left, top) }
    }

    override fun line(text: String, face: QuoteCardFace): QuoteCardLine {
        val layout = measure(text, face, Constraints(), TextUnit.Unspecified, 1)
        val baseline = layout.firstBaseline
        return QuoteCardLine(layout.multiParagraph.width, -baseline, layout.size.height - baseline) { canvas, left, y ->
            layout.draw(canvas, left, y - baseline)
        }
    }
}
