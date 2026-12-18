package com.biliscript.android.export

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.toArgb
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.VideoClip
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.theme.resolveBiliScriptColors
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal const val QUOTE_CARD_EXPORT_WIDTH_PX: Int = 1200

@Immutable
internal data class QuoteCardLine(
    val primary: String,
    val secondary: String = ""
)

@Immutable
internal data class QuoteCardSpec(
    val videoTitle: String,
    val author: String = "",
    val timestampLabel: String = "",
    val lines: List<QuoteCardLine>,
    val bilingualDisplayOrder: String = "original-first",
    val palette: ReaderPalette = ReaderPalette.FLYME,
    val isDark: Boolean = false
)

internal object QuoteCardRenderer {
    private const val MIN_EXPORT_WIDTH_PX = 1080
    private const val MIN_ASPECT_HEIGHT_RATIO = 0.5625f // 16:9 baseline (675px at 1200px width)

    fun buildFileName(
        clip: VideoClip,
        startSec: Double? = null,
        includeDateInFilename: Boolean = true,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): String {
        val baseTitle = ArtifactExporter.sanitizeExportFileName(
            raw = clip.title.ifBlank { clip.bvid },
            fallback = "biliscript-quote"
        )
        val dateRaw = if (includeDateInFilename) {
            clip.uploadDate.trim().ifBlank { formatLocalDate(nowMillis, timeZone) }
        } else {
            ""
        }
        val datePrefix = if (dateRaw.isNotEmpty()) {
            "${ArtifactExporter.sanitizeExportFileName(dateRaw, fallback = formatLocalDate(nowMillis, timeZone))}-"
        } else {
            ""
        }
        val timeSuffix = startSec
            ?.takeIf { it.isFinite() && it >= 0.0 }
            ?.let { "-" + formatTimestampSeconds(it).replace(':', '-') }
            .orEmpty()
        return ArtifactExporter.sanitizeExportFileName(
            raw = "$datePrefix$baseTitle-quote$timeSuffix.png",
            fallback = "biliscript-quote.png"
        )
    }

    fun renderPngBytes(
        spec: QuoteCardSpec,
        widthPx: Int = QUOTE_CARD_EXPORT_WIDTH_PX
    ): ByteArray {
        val bitmap = renderBitmap(spec = spec, widthPx = widthPx)
        return try {
            val stream = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
            stream.toByteArray()
        } finally {
            bitmap.recycle()
        }
    }

    fun renderBitmap(
        spec: QuoteCardSpec,
        widthPx: Int = QUOTE_CARD_EXPORT_WIDTH_PX
    ): Bitmap {
        val width = widthPx.coerceAtLeast(MIN_EXPORT_WIDTH_PX)
        val scale = width / QUOTE_CARD_EXPORT_WIDTH_PX.toFloat()
        val colors = resolveBiliScriptColors(darkTheme = spec.isDark, palette = spec.palette)
        val isEditorial = colors.isEditorial
        val translationFirst = spec.bilingualDisplayOrder == "translation-first"

        val outerPad = 56f * scale
        val cardRadius = (if (isEditorial) 20f else 36f) * scale
        val cardPadX = 64f * scale
        val cardPadTop = 60f * scale
        val cardPadBottom = 52f * scale
        val accentBarWidth = (if (isEditorial) 5f else 6f) * scale
        val accentBarGap = 28f * scale
        val contentWidth = (width - outerPad * 2f - cardPadX * 2f).toInt().coerceAtLeast(320)
        val quoteTextWidth = (contentWidth - accentBarWidth - accentBarGap).toInt().coerceAtLeast(240)

        val quoteTypeface = if (isEditorial) Typeface.SERIF else Typeface.SANS_SERIF
        val uiTypeface = Typeface.SANS_SERIF

        val normalizedLines = spec.lines
            .map { QuoteCardLine(it.primary.trim(), it.secondary.trim()) }
            .filter { it.primary.isNotEmpty() || it.secondary.isNotEmpty() }
            .ifEmpty { listOf(QuoteCardLine(primary = spec.videoTitle.ifBlank { "视频字幕摘录" })) }

        val totalCharCount = normalizedLines.sumOf { it.primary.length + it.secondary.length }
        val baseQuoteSize = when {
            normalizedLines.size >= 5 || totalCharCount > 240 -> 34f
            normalizedLines.size >= 3 || totalCharCount > 140 -> 38f
            totalCharCount > 70 -> 42f
            else -> 46f
        } * scale

        val topLinePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.textPrimary.toArgb()
            textSize = baseQuoteSize
            typeface = quoteTypeface
        }
        val bottomLinePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.textSecondary.toArgb()
            textSize = (baseQuoteSize * 0.78f).coerceAtLeast(24f * scale)
            typeface = if (isEditorial) Typeface.SERIF else uiTypeface
        }
        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.textPrimary.toArgb()
            textSize = 27f * scale
            typeface = Typeface.create(if (isEditorial) Typeface.SERIF else uiTypeface, Typeface.BOLD)
        }
        val metaPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.textSecondary.toArgb()
            textSize = 23f * scale
            typeface = uiTypeface
            fontFeatureSettings = "tnum"
        }
        val timestampPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.timeAccent.toArgb()
            textSize = 24f * scale
            typeface = Typeface.create(uiTypeface, Typeface.BOLD)
            fontFeatureSettings = "tnum"
        }
        val brandPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = colors.textFaint.toArgb()
            textSize = 21f * scale
            typeface = uiTypeface
            letterSpacing = 0.04f
        }

        data class MeasuredQuotePair(
            val topLayout: StaticLayout,
            val bottomLayout: StaticLayout?
        )

        val measuredPairs = normalizedLines.map { line ->
            val hasBoth = line.primary.isNotEmpty() && line.secondary.isNotEmpty()
            val topText = when {
                hasBoth && translationFirst -> line.secondary
                line.primary.isNotEmpty() -> line.primary
                else -> line.secondary
            }
            val bottomText = when {
                hasBoth && translationFirst -> line.primary
                hasBoth -> line.secondary
                else -> ""
            }
            val topLayout = buildStaticLayout(topText, topLinePaint, quoteTextWidth, lineSpacingMult = 1.42f)
            val bottomLayout = if (bottomText.isNotEmpty()) {
                buildStaticLayout(bottomText, bottomLinePaint, quoteTextWidth, lineSpacingMult = 1.38f)
            } else {
                null
            }
            MeasuredQuotePair(topLayout, bottomLayout)
        }

        val pairInnerGap = 10f * scale
        val pairOuterGap = 24f * scale
        val quoteBlockHeight = measuredPairs.foldIndexed(0f) { index, acc, pair ->
            val pairHeight = pair.topLayout.height +
                (pair.bottomLayout?.let { pairInnerGap + it.height } ?: 0f)
            acc + pairHeight + if (index < measuredPairs.lastIndex) pairOuterGap else 0f
        }

        val headerRowHeight = if (spec.timestampLabel.isNotBlank()) 44f * scale else 20f * scale
        val headerToQuoteGap = 26f * scale
        val quoteToDividerGap = 44f * scale
        val dividerToFooterGap = 28f * scale

        val titleText = spec.videoTitle.trim().ifBlank { "B 站视频摘录" }
        val titleLayout = buildStaticLayout(titleText, titlePaint, contentWidth, lineSpacingMult = 1.28f, maxLines = 2)
        val authorText = spec.author.trim().let { if (it.isNotEmpty()) "UP · $it" else "" }
        val footerMetaHeight = 32f * scale
        val footerHeight = titleLayout.height + 12f * scale + footerMetaHeight

        val cardMinHeight = width * MIN_ASPECT_HEIGHT_RATIO - outerPad * 2f
        val requiredCardHeight = cardPadTop +
            headerRowHeight +
            headerToQuoteGap +
            quoteBlockHeight +
            quoteToDividerGap +
            1f * scale +
            dividerToFooterGap +
            footerHeight +
            cardPadBottom
        val cardHeight = maxOf(cardMinHeight, requiredCardHeight)
        val totalHeight = (cardHeight + outerPad * 2f).toInt()

        val bitmap = Bitmap.createBitmap(width, totalHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        // Outer canvas background strictly uses current theme quadrant token (no gradients in editorial).
        canvas.drawColor(colors.canvas.toArgb())

        val cardRect = RectF(outerPad, outerPad, width - outerPad, totalHeight - outerPad)
        val cardSurfaceColor = if (isEditorial) colors.elevated else colors.card
        val cardFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = cardSurfaceColor.toArgb()
        }
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = (if (isEditorial) 2f else 1.5f) * scale
            color = colors.border.toArgb()
        }

        canvas.drawRoundRect(cardRect, cardRadius, cardRadius, cardFillPaint)

        // Flyme allows a crisp flat blue-mist top band tint; editorial remains strictly flat warm paper.
        if (!isEditorial) {
            canvas.save()
            val clipPath = android.graphics.Path().apply {
                addRoundRect(cardRect, cardRadius, cardRadius, android.graphics.Path.Direction.CW)
            }
            canvas.clipPath(clipPath)
            val topBandPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = colors.accentSoft.toArgb()
            }
            canvas.drawRect(
                cardRect.left,
                cardRect.top,
                cardRect.right,
                cardRect.top + 10f * scale,
                topBandPaint
            )
            canvas.restore()
        }

        canvas.drawRoundRect(cardRect, cardRadius, cardRadius, borderPaint)

        val contentLeft = cardRect.left + cardPadX
        val contentRight = cardRect.right - cardPadX
        var cursorY = cardRect.top + cardPadTop

        // Top editorial rule or timestamp pill
        if (spec.timestampLabel.isNotBlank()) {
            val pillText = spec.timestampLabel.trim()
            val textWidth = timestampPaint.measureText(pillText)
            val pillPadX = 18f * scale
            val pillHeight = 40f * scale
            val pillRect = RectF(
                contentLeft,
                cursorY,
                contentLeft + textWidth + pillPadX * 2f,
                cursorY + pillHeight
            )
            val pillBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = colors.accentSoft.toArgb()
            }
            canvas.drawRoundRect(pillRect, pillHeight / 2f, pillHeight / 2f, pillBgPaint)
            val pillBaseline = pillRect.centerY() - (timestampPaint.descent() + timestampPaint.ascent()) / 2f
            canvas.drawText(pillText, pillRect.left + pillPadX, pillBaseline, timestampPaint)
        } else {
            val rulePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = colors.accent.toArgb()
            }
            canvas.drawRoundRect(
                RectF(contentLeft, cursorY + 6f * scale, contentLeft + 56f * scale, cursorY + 11f * scale),
                3f * scale,
                3f * scale,
                rulePaint
            )
        }

        cursorY += headerRowHeight + headerToQuoteGap

        // Left accent vertical quote bar spanning all quote lines.
        val quoteStartY = cursorY
        val accentBarPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = colors.accent.toArgb()
        }
        val barRect = RectF(
            contentLeft,
            quoteStartY + 6f * scale,
            contentLeft + accentBarWidth,
            quoteStartY + quoteBlockHeight - 6f * scale
        )
        canvas.drawRoundRect(barRect, accentBarWidth / 2f, accentBarWidth / 2f, accentBarPaint)

        // Draw quote lines.
        val textLeft = contentLeft + accentBarWidth + accentBarGap
        measuredPairs.forEachIndexed { index, pair ->
            canvas.save()
            canvas.translate(textLeft, cursorY)
            pair.topLayout.draw(canvas)
            canvas.restore()
            cursorY += pair.topLayout.height

            pair.bottomLayout?.let { bottom ->
                cursorY += pairInnerGap
                canvas.save()
                canvas.translate(textLeft, cursorY)
                bottom.draw(canvas)
                canvas.restore()
                cursorY += bottom.height
            }
            if (index < measuredPairs.lastIndex) {
                cursorY += pairOuterGap
            }
        }

        // Pin footer cleanly to bottom of card while maintaining minimum spacing.
        val footerTop = maxOf(
            cursorY + quoteToDividerGap,
            cardRect.bottom - cardPadBottom - footerHeight - dividerToFooterGap - 1f * scale
        )
        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = colors.border.toArgb()
        }
        canvas.drawRect(contentLeft, footerTop, contentRight, footerTop + 1.5f * scale, dividerPaint)

        var footerY = footerTop + dividerToFooterGap
        canvas.save()
        canvas.translate(contentLeft, footerY)
        titleLayout.draw(canvas)
        canvas.restore()
        footerY += titleLayout.height + 12f * scale

        val metaBaseline = footerY - metaPaint.ascent()
        if (authorText.isNotEmpty()) {
            canvas.drawText(authorText, contentLeft, metaBaseline, metaPaint)
        }
        val brandText = "BiliScript"
        val brandWidth = brandPaint.measureText(brandText)
        canvas.drawText(brandText, contentRight - brandWidth, metaBaseline, brandPaint)

        return bitmap
    }

    private fun buildStaticLayout(
        text: String,
        paint: TextPaint,
        width: Int,
        lineSpacingMult: Float,
        maxLines: Int = Int.MAX_VALUE
    ): StaticLayout = StaticLayout.Builder
        .obtain(text, 0, text.length, paint, width)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setLineSpacing(0f, lineSpacingMult)
        .setIncludePad(false)
        .setMaxLines(maxLines)
        .build()

    private fun formatLocalDate(nowMillis: Long, timeZone: TimeZone): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            this.timeZone = timeZone
        }
        return formatter.format(Date(nowMillis))
    }
}
