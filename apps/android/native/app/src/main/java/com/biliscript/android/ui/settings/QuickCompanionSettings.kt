package com.biliscript.android.ui.settings

import android.os.Build
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import com.biliscript.android.BallMode
import com.biliscript.android.QuickCompanion
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton

@Composable
internal fun QuickCompanionSettings() {
    val context = LocalContext.current
    val activity = LocalActivity.current
    var mode by remember { mutableStateOf(QuickCompanion.mode(context)) }
    var pending by rememberSaveable { mutableStateOf<BallMode?>(null) }

    fun select(target: BallMode, request: Boolean = true) {
        val needsOverlay = target != BallMode.OFF && !Settings.canDrawOverlays(context)
        val needsMedia = target == BallMode.AUTO && !QuickCompanion.hasMediaAccess(context)
        if (!needsOverlay && !needsMedia) {
            QuickCompanion.setMode(context, target)
            mode = target
            return
        }
        if (!request) return
        pending = target
        val opened = if (needsOverlay) QuickCompanion.openOverlaySettings(context)
            else QuickCompanion.openMediaSettings(context)
        if (!opened) pending = null
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        val target = pending
        pending = null
        mode = QuickCompanion.mode(context)
        if (target != null) select(target, request = false)
    }

    val spacing = BiliScriptSpacing.group
    val row = Modifier.padding(horizontal = spacing, vertical = BiliScriptSpacing.related)
    SettingsGroupCard(title = "快捷伴读", contentPadding = PaddingValues(0.dp)) {
        SettingsToggleRow(
            title = "伴读悬浮球",
            subtitle = if (mode == BallMode.OFF) "分享视频后，收起面板可用悬浮球返回伴读。需要悬浮窗权限。"
                else "收起分享面板后点按悬浮球返回伴读，拖到底部的 × 可关闭。",
            checked = mode != BallMode.OFF,
            onCheckedChange = { select(if (it) BallMode.SHARE else BallMode.OFF) },
            modifier = row,
            testTag = "quick_companion_toggle",
            searchKey = "companion.ball"
        )
        if (mode != BallMode.OFF) {
            SettingsRowDivider()
            SettingsToggleRow(
                title = "自动识别播放",
                subtitle = "播放 B 站视频时自动显示悬浮球。需授予通知使用权，可访问各应用的通知。BiliScript 不读取通知正文。",
                checked = mode == BallMode.AUTO,
                onCheckedChange = { select(if (it) BallMode.AUTO else BallMode.SHARE) },
                modifier = row,
                testTag = "quick_companion_auto",
                searchKey = "companion.autoDetect"
            )
        }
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
