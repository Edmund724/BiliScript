package com.biliscript.android.ui.settings

import android.os.Build
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.biliscript.android.QuickCompanion
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton

@Composable
internal fun QuickCompanionSettings() {
    val context = LocalContext.current
    val activity = LocalActivity.current
    var media by remember { mutableStateOf(false) }
    var overlay by remember { mutableStateOf(false) }
    var enabled by remember { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        media = QuickCompanion.hasMediaAccess(context)
        overlay = Settings.canDrawOverlays(context)
        enabled = QuickCompanion.isBallEnabled(context)
    }

    val canShowBall = media && overlay
    val spacing = BiliScriptSpacing.lg
    SettingsGroupCard(title = "快捷伴读", contentPadding = PaddingValues(0.dp)) {
        Text(
            text = "系统通知使用权允许访问各应用的通知。BiliScript 仅用它识别 B 站播放的视频，不读取通知正文。",
            color = BiliScriptTheme.colors.textSecondary,
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(start = spacing, end = spacing, top = spacing)
        )
        SettingsEntryRow(
            icon = Icons.Outlined.Notifications,
            title = "通知使用权",
            subtitle = "",
            statusText = if (media) "已允许" else "未允许",
            onClick = { QuickCompanion.openMediaSettings(context) },
            testTag = "quick_companion_media"
        )
        SettingsRowDivider()
        SettingsEntryRow(
            icon = Icons.Outlined.Layers,
            title = "悬浮窗权限",
            subtitle = "",
            statusText = if (overlay) "已允许" else "未允许",
            onClick = { QuickCompanion.openOverlaySettings(context) },
            testTag = "quick_companion_overlay"
        )
        SettingsRowDivider()
        SettingsToggleRow(
            title = "伴读悬浮球",
            subtitle = when {
                canShowBall -> "播放 B 站视频时显示，拖到底部的 × 可关闭"
                !media && !overlay -> "请先允许通知使用权和悬浮窗权限"
                !media -> "请先允许通知使用权"
                else -> "请先允许悬浮窗权限"
            },
            checked = enabled && canShowBall,
            enabled = canShowBall,
            onCheckedChange = {
                QuickCompanion.setBallEnabled(context, it)
                enabled = QuickCompanion.isBallEnabled(context)
            },
            modifier = Modifier.padding(horizontal = spacing, vertical = BiliScriptSpacing.sm),
            testTag = "quick_companion_toggle"
        )
        if (Build.VERSION.SDK_INT >= 33 && activity != null) {
            BiliSecondaryButton(
                text = "添加到系统快捷设置",
                onClick = { QuickCompanion.addTile(activity) },
                modifier = Modifier.fillMaxWidth().padding(start = spacing, end = spacing, bottom = spacing)
            )
        } else {
            Text(
                text = "下拉系统快捷设置，点「编辑」添加 BiliScript。",
                color = BiliScriptTheme.colors.textSecondary,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(start = spacing, end = spacing, bottom = spacing)
            )
        }
    }
}
