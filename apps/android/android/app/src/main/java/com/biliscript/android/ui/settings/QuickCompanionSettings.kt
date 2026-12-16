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
import androidx.compose.runtime.saveable.rememberSaveable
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

private enum class BallPermission { Media, Overlay }

@Composable
internal fun QuickCompanionSettings() {
    val context = LocalContext.current
    val activity = LocalActivity.current
    var media by remember { mutableStateOf(QuickCompanion.hasMediaAccess(context)) }
    var overlay by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var enabled by remember { mutableStateOf(QuickCompanion.isBallEnabled(context)) }
    var pending by rememberSaveable { mutableStateOf<BallPermission?>(null) }

    fun toggle(value: Boolean) {
        when {
            value && !media -> {
                pending = BallPermission.Media
                if (!QuickCompanion.openMediaSettings(context)) pending = null
            }
            value && !overlay -> {
                pending = BallPermission.Overlay
                if (!QuickCompanion.openOverlaySettings(context)) pending = null
            }
            else -> {
                QuickCompanion.setBallEnabled(context, value)
                enabled = value
            }
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        media = QuickCompanion.hasMediaAccess(context)
        overlay = Settings.canDrawOverlays(context)
        enabled = QuickCompanion.isBallEnabled(context)
        val requested = pending
        pending = null
        if (enabled && (!media || !overlay)) toggle(false)
        if ((requested == BallPermission.Media && media) ||
            (requested == BallPermission.Overlay && overlay && media)
        ) toggle(true)
    }

    val canShowBall = media && overlay
    val spacing = BiliScriptSpacing.group
    SettingsGroupCard(title = "快捷伴读", contentPadding = PaddingValues(0.dp)) {
        SettingsToggleRow(
            title = "伴读悬浮球",
            subtitle = when {
                enabled && canShowBall -> "播放 B 站视频时显示，拖到底部的 × 可关闭"
                !media && !overlay -> "通知使用权用于识别 B 站播放状态，悬浮窗权限用于显示悬浮球"
                !media -> "开启时申请通知使用权，用于识别 B 站视频"
                !overlay -> "在「显示在其他应用上层」中选择 BiliScript"
                else -> "在播放视频时点按悬浮球打开伴读"
            },
            checked = enabled && canShowBall,
            onCheckedChange = ::toggle,
            modifier = Modifier.padding(horizontal = spacing, vertical = BiliScriptSpacing.related),
            testTag = "quick_companion_toggle"
        )
        SettingsRowDivider()
        Text(
            text = "通知使用权允许访问各应用的通知。BiliScript 仅用它识别 B 站播放的视频，不读取通知正文。未授权也可从 B 站分享视频，或通过快捷设置选择观看历史。",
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
