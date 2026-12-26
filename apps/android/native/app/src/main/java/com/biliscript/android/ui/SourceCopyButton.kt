package com.biliscript.android.ui

import android.content.ClipData
import android.content.ClipboardManager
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import com.biliscript.android.R
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton
import kotlinx.coroutines.delay

@Composable
internal fun SourceCopyButton(
    source: String,
    clipLabel: String,
    actionLabel: String,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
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
                val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return@BiliTouchIconButton
                clipboard.setPrimaryClip(ClipData.newPlainText(clipLabel, source))
                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                copied = true
            },
            contentDescription = if (copied) "已$actionLabel" else actionLabel,
            tint = if (copied) colors.success else colors.textSecondary,
            modifier = modifier
        ) {
            Icon(
                painter = painterResource(if (copied) R.drawable.ms_check else R.drawable.ms_content_copy),
                contentDescription = null
            )
        }
    }
}
