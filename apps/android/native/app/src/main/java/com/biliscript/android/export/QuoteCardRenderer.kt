package com.biliscript.android.export

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.reader.QUOTE_CARD_EXPORT_WIDTH_PX
import com.biliscript.mobile.reader.QuoteCardBlock
import com.biliscript.mobile.reader.QuoteCardFace
import com.biliscript.mobile.reader.QuoteCardLine
import com.biliscript.mobile.reader.QuoteCardSpec
import com.biliscript.mobile.reader.QuoteCardText
import com.biliscript.mobile.reader.quoteCardFileName
import com.biliscript.mobile.reader.renderQuoteCard
import java.io.ByteArrayOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal object QuoteCardRenderer {
    fun buildFileName(
        clip: VideoClip,
        startSec: Double? = null,
        includeDateInFilename: Boolean = true,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault()
    ): String = quoteCardFileName(
        title = clip.title.ifBlank { clip.bvid },
        uploadDate = clip.uploadDate,
        startSec = startSec,
        includeDateInFilename = includeDateInFilename,
        localDate = formatLocalDate(nowMillis, timeZone)
    )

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
    ): Bitmap = renderQuoteCard(spec, AndroidQuoteText(), widthPx).asAndroidBitmap()

    private fun formatLocalDate(nowMillis: Long, timeZone: TimeZone): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            this.timeZone = timeZone
        }
        return formatter.format(Date(nowMillis))
    }
}

private class AndroidQuoteText : QuoteCardText {
    private val cache = mutableMapOf<QuoteCardFace, TextPaint>()

    private fun paint(face: QuoteCardFace): TextPaint = cache.getOrPut(face) {
        TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = face.color.toArgb()
            textSize = face.sizePx
            val family = if (face.serif) Typeface.SERIF else Typeface.SANS_SERIF
            typeface = if (face.bold) Typeface.create(family, Typeface.BOLD) else family
            if (face.tabular) fontFeatureSettings = "tnum"
            letterSpacing = face.letterSpacing
        }
    }

    override fun paragraph(
        text: String, face: QuoteCardFace, width: Int, lineSpacing: Float, maxLines: Int
    ): QuoteCardBlock {
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint(face), width)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(0f, lineSpacing)
            .setIncludePad(false)
            .setMaxLines(maxLines)
            .build()
        return QuoteCardBlock(layout.height) { canvas, left, top ->
            canvas.save()
            canvas.translate(left, top)
            layout.draw(canvas.nativeCanvas)
            canvas.restore()
        }
    }

    override fun line(text: String, face: QuoteCardFace): QuoteCardLine {
        val paint = paint(face)
        return QuoteCardLine(paint.measureText(text), paint.ascent(), paint.descent()) { canvas, left, baseline ->
            canvas.nativeCanvas.drawText(text, left, baseline, paint)
        }
    }
}
