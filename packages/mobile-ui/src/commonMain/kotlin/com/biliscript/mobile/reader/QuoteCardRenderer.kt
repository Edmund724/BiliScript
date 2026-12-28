package com.biliscript.mobile.reader

import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.*
import com.biliscript.mobile.theme.resolveBiliScriptColors

private const val MIN_EXPORT_WIDTH_PX = 1080
private const val MIN_ASPECT_HEIGHT_RATIO = 0.5625f

internal data class QuoteCardFace(
    val color: Color,
    val sizePx: Float,
    val serif: Boolean = false,
    val bold: Boolean = false,
    val tabular: Boolean = false,
    val letterSpacing: Float = 0f
)

internal class QuoteCardBlock(val height: Int, val draw: (canvas: Canvas, left: Float, top: Float) -> Unit)

internal class QuoteCardLine(
    val width: Float,
    val ascent: Float,
    val descent: Float,
    val draw: (canvas: Canvas, left: Float, baseline: Float) -> Unit
)

internal interface QuoteCardText {
    fun paragraph(
        text: String, face: QuoteCardFace, width: Int, lineSpacing: Float, maxLines: Int = Int.MAX_VALUE
    ): QuoteCardBlock
    fun line(text: String, face: QuoteCardFace): QuoteCardLine
}

private fun paint(color: Color) = Paint().apply {
    this.color = color
    isAntiAlias = true
}

private fun Canvas.rounded(rect: Rect, radius: Float, paint: Paint) {
    drawRoundRect(rect.left, rect.top, rect.right, rect.bottom, radius, radius, paint)
}

internal fun renderQuoteCard(
    spec: QuoteCardSpec, text: QuoteCardText, widthPx: Int = QUOTE_CARD_EXPORT_WIDTH_PX
): ImageBitmap {
    val width = widthPx.coerceAtLeast(MIN_EXPORT_WIDTH_PX)
    val scale = width / QUOTE_CARD_EXPORT_WIDTH_PX.toFloat()
    val colors = resolveBiliScriptColors(darkTheme = spec.isDark, palette = spec.palette)
    val editorial = colors.isEditorial
    val outerPad = 56f * scale
    val cardRadius = (if (editorial) 20f else 36f) * scale
    val cardPadX = 64f * scale
    val cardPadTop = 60f * scale
    val cardPadBottom = 52f * scale
    val accentWidth = (if (editorial) 5f else 6f) * scale
    val accentGap = 28f * scale
    val contentWidth = (width - outerPad * 2f - cardPadX * 2f).toInt().coerceAtLeast(320)
    val quoteWidth = (contentWidth - accentWidth - accentGap).toInt().coerceAtLeast(240)

    val lines = spec.lines.map { it.trim() }.filter { it.isNotEmpty() }
        .ifEmpty { listOf(spec.videoTitle.ifBlank { "视频字幕摘录" }) }
    val total = lines.sumOf { it.length }
    val quoteSize = when {
        lines.size >= 5 || total > 240 -> 34f
        lines.size >= 3 || total > 140 -> 38f
        total > 70 -> 42f
        else -> 46f
    } * scale
    val quoteFace = QuoteCardFace(colors.textPrimary, quoteSize, serif = editorial)
    val quotes = lines.map { text.paragraph(it, quoteFace, quoteWidth, lineSpacing = 1.42f) }
    val lineGap = 24f * scale
    val quoteHeight = quotes.sumOf { it.height } + quotes.lastIndex * lineGap
    val title = text.paragraph(
        spec.videoTitle.trim().ifEmpty { "B 站视频摘录" },
        QuoteCardFace(colors.textPrimary, 27f * scale, serif = editorial, bold = true),
        contentWidth, lineSpacing = 1.28f, maxLines = 2
    )
    val author = spec.author.trim().let { if (it.isNotEmpty()) "UP · $it" else "" }
    val meta = text.line(author, QuoteCardFace(colors.textSecondary, 23f * scale, tabular = true))
    val brand = text.line("BiliScript", QuoteCardFace(colors.textFaint, 21f * scale, letterSpacing = 0.04f))
    val timestamp = spec.timestampLabel.trim().takeIf { it.isNotEmpty() }?.let {
        text.line(it, QuoteCardFace(colors.timeAccent, 24f * scale, bold = true, tabular = true))
    }
    val headerHeight = (if (timestamp != null) 44f else 20f) * scale
    val headerGap = 26f * scale
    val dividerGap = 44f * scale
    val footerGap = 28f * scale
    val footerHeight = title.height + 12f * scale + 32f * scale
    val minHeight = width * MIN_ASPECT_HEIGHT_RATIO - outerPad * 2f
    val requiredHeight = cardPadTop + headerHeight + headerGap + quoteHeight +
        dividerGap + 1f * scale + footerGap + footerHeight + cardPadBottom
    val height = (maxOf(minHeight, requiredHeight) + outerPad * 2f).toInt()

    val bitmap = ImageBitmap(width, height, ImageBitmapConfig.Argb8888)
    val canvas = Canvas(bitmap)
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint(colors.canvas))
    val card = Rect(outerPad, outerPad, width - outerPad, height - outerPad)
    canvas.rounded(card, cardRadius, paint(if (editorial) colors.elevated else colors.card))
    if (!editorial) {
        canvas.save()
        canvas.clipPath(Path().apply { addRoundRect(RoundRect(card, CornerRadius(cardRadius))) })
        canvas.drawRect(card.left, card.top, card.right, card.top + 10f * scale, paint(colors.accentSoft))
        canvas.restore()
    }
    canvas.rounded(card, cardRadius, paint(colors.border).apply {
        style = PaintingStyle.Stroke
        strokeWidth = (if (editorial) 2f else 1.5f) * scale
    })

    val left = card.left + cardPadX
    val right = card.right - cardPadX
    var y = card.top + cardPadTop
    if (timestamp != null) {
        val padding = 18f * scale
        val pill = Rect(left, y, left + timestamp.width + padding * 2f, y + 40f * scale)
        canvas.rounded(pill, 20f * scale, paint(colors.accentSoft))
        timestamp.draw(canvas, left + padding, pill.center.y - (timestamp.descent + timestamp.ascent) / 2f)
    } else {
        val rule = Rect(left, y + 6f * scale, left + 56f * scale, y + 11f * scale)
        canvas.rounded(rule, 3f * scale, paint(colors.accent))
    }
    y += headerHeight + headerGap
    val bar = Rect(left, y + 6f * scale, left + accentWidth, y + quoteHeight - 6f * scale)
    canvas.rounded(bar, accentWidth / 2f, paint(colors.accent))
    quotes.forEachIndexed { index, block ->
        block.draw(canvas, left + accentWidth + accentGap, y)
        y += block.height
        if (index != quotes.lastIndex) y += lineGap
    }

    val divider = maxOf(y + dividerGap, card.bottom - cardPadBottom - footerHeight - footerGap - 1f * scale)
    canvas.drawRect(left, divider, right, divider + 1.5f * scale, paint(colors.border))
    val footerY = divider + footerGap
    title.draw(canvas, left, footerY)
    val baseline = footerY + (title.height + 12f * scale) - meta.ascent
    if (author.isNotEmpty()) meta.draw(canvas, left, baseline)
    brand.draw(canvas, right - brand.width, baseline)
    return bitmap
}
