package com.biliscript.android.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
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

private fun BiliScriptColors.androidShapes() = materialShapes().copy(
    largeIncreased = RoundedCornerShape(if (isEditorial) BiliScriptRadius.lg else BiliScriptRadius.xl),
    extraLargeIncreased = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xl else BiliScriptRadius.panel),
    extraExtraLarge = RoundedCornerShape(if (isEditorial) BiliScriptRadius.xxl else BiliScriptRadius.panel)
)

@Composable
internal fun BiliScriptTheme(
    mode: ReaderThemeMode,
    palette: ReaderPalette,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    content: @Composable () -> Unit
) {
    CompositionLocalProvider(
        LocalMouseConnected provides rememberMouseConnected(),
        LocalWindowFold provides rememberWindowFold(),
        LocalPillEffects provides AndroidPillEffects,
        LocalVisualPreferences provides VisualPreferences(
            reducedMotion = rememberBiliReducedMotionEnabled(),
            highContrast = rememberBiliHighContrastEnabled(),
            reducedTransparency = rememberBiliReducedTransparencyEnabled()
        ),
        LocalSurfaceShadow provides { radius, elevated, subtle ->
            Modifier.biliSurfaceShadow(radius, elevated, subtle)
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
