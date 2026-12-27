package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderIcons

internal val ProviderLogoSize = 32.dp
private val ProviderMarkSize = 26.dp

internal val LocalProviderMark = staticCompositionLocalOf<@Composable (String, Modifier) -> Unit> {
    { _, modifier ->
        Icon(ReaderIcons.language, contentDescription = null, modifier = modifier, tint = BiliScriptTheme.colors.textSecondary)
    }
}

@Composable
internal fun ProviderLogo(
    presetId: String,
    boxSize: Dp = ProviderLogoSize,
    markSize: Dp = ProviderMarkSize
) {
    val modifier = Modifier
        .size(boxSize)
        .padding((boxSize - markSize) / 2)
    LocalProviderMark.current(presetId, modifier)
}
