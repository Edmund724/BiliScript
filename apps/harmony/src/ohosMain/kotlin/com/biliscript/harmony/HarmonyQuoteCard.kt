@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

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
import kotlinx.cinterop.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Image
import platform.posix.localtime_r
import platform.posix.time_tVar
import platform.posix.tm

internal fun harmonyLocalDate(atMs: Long = kotlin.time.Clock.System.now().toEpochMilliseconds()): String = memScoped {
    val now = alloc<time_tVar>()
    now.value = atMs / 1000L
    val local = alloc<tm>()
    val result = localtime_r(now.ptr, local.ptr) ?: return "1970-01-01"
    val year = result.pointed.tm_year + 1900
    val month = (result.pointed.tm_mon + 1).toString().padStart(2, '0')
    val day = result.pointed.tm_mday.toString().padStart(2, '0')
    "$year-$month-$day"
}

internal fun encodeHarmonyQuoteCardPng(bitmap: ImageBitmap): ByteArray {
    val image = Image.makeFromBitmap(bitmap.asSkiaBitmap())
    try {
        val data = checkNotNull(image.encodeToData(EncodedImageFormat.PNG)) { "无法编码金句卡 PNG" }
        try {
            return data.bytes
        } finally {
            data.close()
        }
    } finally {
        image.close()
    }
}

internal class HarmonyQuoteText(private val measurer: TextMeasurer) : QuoteCardText {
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

internal enum class HarmonyQuoteExportAction { SHARE, SAVE_AS }

@Composable
internal fun HarmonyQuoteCardDialog(
    spec: QuoteCardSpec,
    fileName: String,
    onExport: suspend (fileName: String, pngBytes: ByteArray, action: HarmonyQuoteExportAction) -> Unit,
    onDismiss: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val measurer = rememberTextMeasurer(cacheSize = 0)
    var preview by remember { mutableStateOf<ImageBitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(spec, measurer) {
        try {
            preview = withContext(Dispatchers.Default) {
                renderQuoteCard(spec, HarmonyQuoteText(measurer))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "无法生成金句卡，请缩短选段后重试。"
        }
    }

    fun send(action: HarmonyQuoteExportAction) {
        val bitmap = preview ?: return
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                val bytes = withContext(Dispatchers.Default) { encodeHarmonyQuoteCardPng(bitmap) }
                onExport(fileName, bytes, action)
                onDismiss()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = failure.message ?: when (action) {
                    HarmonyQuoteExportAction.SHARE -> "无法调起系统分享，请稍后重试。"
                    HarmonyQuoteExportAction.SAVE_AS -> "无法保存金句卡，请稍后重试。"
                }
            } finally {
                busy = false
            }
        }
    }

    QuoteCardPreviewDialog(
        preview = preview,
        busy = busy,
        error = error,
        onShare = { send(HarmonyQuoteExportAction.SHARE) },
        onSaveAs = { send(HarmonyQuoteExportAction.SAVE_AS) },
        onSaveGallery = null,
        onDismiss = onDismiss
    )
}
