package com.biliscript.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import com.biliscript.android.R
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.BiliSwitch
import kotlinx.coroutines.delay

private const val NOTICE_DURATION_MS = 1500L

@Composable
internal fun AutoReadMenuItem() {
    val enabled = ChatSpeech.autoReadEnabled
    DropdownMenuItem(
        text = { Text("自动朗读新回复") },
        trailingIcon = { BiliSwitch(checked = enabled, onCheckedChange = null) },
        onClick = { ChatSpeech.toggleAutoRead() },
        modifier = Modifier.testTag("chat_auto_read").semantics {
            stateDescription = if (enabled) "已开启" else "已关闭"
        }
    )
}

internal class AutoReadControl {
    private var notice by mutableIntStateOf(0)

    @Composable
    fun Button() {
        val enabled = ChatSpeech.autoReadEnabled
        BiliTouchIconButton(
            onClick = {
                ChatSpeech.toggleAutoRead()
                notice++
            },
            contentDescription = if (enabled) "关闭自动朗读" else "开启自动朗读",
            modifier = Modifier.testTag("chat_auto_read").semantics {
                stateDescription = if (enabled) "已开启" else "已关闭"
            }
        ) {
            Icon(
                painterResource(if (enabled) R.drawable.ms_volume_up else R.drawable.ms_volume_off),
                contentDescription = null
            )
        }
    }

    @Composable
    fun Feedback() {
        if (notice == 0) return
        val accessibility = LocalAccessibilityManager.current
        LaunchedEffect(notice) {
            delay(accessibility?.calculateRecommendedTimeoutMillis(NOTICE_DURATION_MS, containsText = true) ?: NOTICE_DURATION_MS)
            notice = 0
        }
        val colors = BiliScriptTheme.colors
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(
                text = if (ChatSpeech.autoReadEnabled) "自动朗读已开启" else "自动朗读已关闭",
                color = colors.onToast,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier
                    .background(colors.toast, RoundedCornerShape(BiliScriptRadius.md))
                    .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
            )
        }
    }
}
