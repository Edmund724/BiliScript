package com.biliscript.android.ui.theme

import com.biliscript.mobile.chat.LocalChatMenuShadow
import com.biliscript.mobile.chat.LocalStreamBoundaries
import com.biliscript.mobile.chat.LocalSendKeyModifier
import com.biliscript.mobile.chat.LocalElapsedRealtime
import com.biliscript.android.ui.chat.androidChatMenuShadow
import com.biliscript.android.ui.chat.AndroidStreamBoundaries
import com.biliscript.android.ui.chat.androidSendKeyModifier
import android.os.SystemClock
import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.input.pointer.PointerIcon
import com.biliscript.mobile.theme.LocalMouseConnected
import com.biliscript.mobile.theme.LocalSliderCursor
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.dialogShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.widgets.rememberAndroidWidgetHost
import com.biliscript.mobile.richmedia.LatexRichMediaRenderer
import com.biliscript.mobile.richmedia.LocalRichMediaRenderer
import com.biliscript.mobile.widgets.LocalWidgetHost
import com.biliscript.mobile.theme.BiliScriptColors
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptTypography
import com.biliscript.mobile.theme.LocalInputPauseEffect
import com.biliscript.mobile.theme.LocalPillEffects
import com.biliscript.mobile.theme.LocalReadingFont
import com.biliscript.mobile.theme.LocalSurfaceShadow
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.MobileTheme
import com.biliscript.mobile.theme.VisualPreferences
import com.biliscript.mobile.theme.materialShapes

internal typealias BiliScriptTheme = com.biliscript.mobile.theme.BiliScriptTheme

private val mediaRenderer = LatexRichMediaRenderer(
    DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
)

private fun BiliScriptColors.androidShapes() = materialShapes().copy(
    largeIncreased = RoundedCornerShape(if (isEditorial) BiliScriptRadius.lg else BiliScriptRadius.xl),
    extraLargeIncreased = dialogShape,
    extraExtraLarge = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xxl else BiliScriptRadius.panel)
)

@Composable
internal fun BiliScriptTheme(
    mode: ReaderThemeMode,
    palette: ReaderPalette,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    content: @Composable () -> Unit
) {
    val context = LocalContext.current
    CompositionLocalProvider(
        LocalMouseConnected provides rememberMouseConnected(),
        LocalSliderCursor provides PointerIcon(android.view.PointerIcon.TYPE_GRAB),
        LocalCopyText provides {
            { label, text ->
                val manager = context.getSystemService(ClipboardManager::class.java)
                manager?.setPrimaryClip(ClipData.newPlainText(label, text))
                manager != null
            }
        },
        LocalElapsedRealtime provides SystemClock::elapsedRealtime,
        LocalStreamBoundaries provides ::AndroidStreamBoundaries,
        LocalSendKeyModifier provides ::androidSendKeyModifier,
        LocalChatMenuShadow provides { radius, ambient, contact -> androidChatMenuShadow(radius, ambient, contact) },
        LocalWindowFold provides rememberWindowFold(),
        LocalPillEffects provides AndroidPillEffects,
        LocalRichMediaRenderer provides mediaRenderer,
        LocalWidgetHost provides rememberAndroidWidgetHost(),
        LocalVisualPreferences provides VisualPreferences(
            reducedMotion = rememberBiliReducedMotionEnabled(),
            highContrast = rememberBiliHighContrastEnabled(),
            reducedTransparency = rememberBiliReducedTransparencyEnabled()
        ),
        LocalSurfaceShadow provides { radius, elevated, subtle ->
            if (radius == null) Modifier.biliCircleShadow(elevated)
            else Modifier.biliSurfaceShadow(radius, elevated, subtle)
        },
        LocalInputPauseEffect provides { publish -> LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { publish() } },
        LocalReadingFont provides { readingFontStore().activeFamily }
    ) {
        MobileTheme(
            mode = mode,
            palette = palette,
            windowWidth = LocalConfiguration.current.screenWidthDp.dp,
            fontSizeScale = fontSizeScale,
            shapes = BiliScriptColors::androidShapes,
            emphasis = BiliScriptTypography::androidEmphasis,
            content = content
        )
    }
}
