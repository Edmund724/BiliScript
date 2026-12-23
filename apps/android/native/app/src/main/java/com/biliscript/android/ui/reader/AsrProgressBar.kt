package com.biliscript.android.ui.reader

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptTheme

@Composable
internal fun AsrProgressBar(fraction: Double?, modifier: Modifier = Modifier) {
    val colors = BiliScriptTheme.colors
    val progressFraction = fraction?.takeIf { it.isFinite() }?.toFloat()?.coerceIn(0f, 1f)
    val barModifier = modifier
        .fillMaxWidth()
        .height(4.dp)
        .clip(RoundedCornerShape(BiliScriptRadius.pill))
    if (progressFraction != null) {
        LinearProgressIndicator(
            progress = { progressFraction },
            modifier = barModifier,
            color = colors.accent,
            trackColor = colors.surface3
        )
    } else {
        LinearProgressIndicator(
            modifier = barModifier,
            color = colors.accent,
            trackColor = colors.surface3
        )
    }
}
