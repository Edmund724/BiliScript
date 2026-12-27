package com.biliscript.android.ui.chat

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.icu.text.BreakIterator
import android.view.KeyEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import com.biliscript.mobile.chat.StreamBoundaries
import java.util.Locale

internal class AndroidStreamBoundaries : StreamBoundaries {
    private val iterator = BreakIterator.getCharacterInstance(Locale.ROOT)
    private var measured: String? = null

    override fun following(text: String, offset: Int): Int {
        if (measured !== text) {
            iterator.setText(text)
            measured = text
        }
        return iterator.following(offset)
    }
}

internal fun androidSendKeyModifier(sendOnEnter: Boolean, onSend: () -> Unit) =
    Modifier.onPreviewKeyEvent {
        val event = it.nativeKeyEvent
        if (!sendOnEnter || !event.hasNoModifiers() ||
            (event.keyCode != KeyEvent.KEYCODE_ENTER && event.keyCode != KeyEvent.KEYCODE_NUMPAD_ENTER)
        ) return@onPreviewKeyEvent false
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onSend()
        true
    }

@Composable
internal fun androidChatMenuShadow(cornerRadius: Dp, ambient: Shadow, contact: Shadow): Modifier {
    val density = LocalDensity.current
    val ambientColorArgb = ambient.color.toArgb()
    val contactColorArgb = contact.color.toArgb()
    val ambientBlurPx = with(density) { ambient.radius.toPx() }
    val contactBlurPx = with(density) { contact.radius.toPx() }
    val ambientSpreadPx = with(density) { ambient.spread.toPx() }
    val contactOffsetYPx = with(density) { contact.offset.y.toPx() }
    val cornerPx = with(density) { cornerRadius.toPx() }

    val ambientPaint = remember(ambientColorArgb, ambientBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = ambientColorArgb
            maskFilter = BlurMaskFilter(ambientBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }
    val contactPaint = remember(contactColorArgb, contactBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = contactColorArgb
            maskFilter = BlurMaskFilter(contactBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }
    return Modifier.drawBehind {
        drawIntoCanvas { canvas ->
            canvas.nativeCanvas.drawRoundRect(
                -ambientSpreadPx,
                -ambientSpreadPx,
                size.width + ambientSpreadPx,
                size.height + ambientSpreadPx,
                cornerPx + ambientSpreadPx,
                cornerPx + ambientSpreadPx,
                ambientPaint
            )
            canvas.nativeCanvas.drawRoundRect(
                0f,
                contactOffsetYPx,
                size.width,
                size.height + contactOffsetYPx,
                cornerPx,
                cornerPx,
                contactPaint
            )
        }
    }
}
