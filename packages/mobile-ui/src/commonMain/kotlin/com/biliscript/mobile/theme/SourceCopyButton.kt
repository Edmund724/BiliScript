package com.biliscript.mobile.theme

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlinx.coroutines.delay

internal val LocalCopyText = staticCompositionLocalOf<@Composable () -> (String, String) -> Boolean> {
    {
        @Suppress("DEPRECATION")
        val clipboard = LocalClipboardManager.current
        remember(clipboard) {
            { _, text ->
                clipboard.setText(AnnotatedString(text))
                true
            }
        }
    }
}

@Composable
internal fun SourceCopyButton(
    source: String,
    clipLabel: String,
    actionLabel: String,
    modifier: Modifier = Modifier
) {
    val copyText = LocalCopyText.current()
    val haptic = LocalHapticFeedback.current
    val colors = BiliScriptTheme.colors
    var copied by remember(source) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1800L)
            copied = false
        }
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        if (copied) {
            Text("已复制", style = MaterialTheme.typography.labelSmall, color = colors.success, maxLines = 1)
        }
        BiliTouchIconButton(
            onClick = {
                if (!copyText(clipLabel, source)) return@BiliTouchIconButton
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                copied = true
            },
            contentDescription = if (copied) "已$actionLabel" else actionLabel,
            tint = if (copied) colors.success else colors.textSecondary,
            modifier = modifier
        ) {
            Icon(
                imageVector = if (copied) ReaderIcons.check else ReaderIcons.contentCopy,
                contentDescription = null
            )
        }
    }
}
