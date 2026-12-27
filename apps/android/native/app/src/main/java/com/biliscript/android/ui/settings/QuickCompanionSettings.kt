package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.AddQuickSettingsTileButton
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsRowDivider
import com.biliscript.mobile.settings.SettingsToggleRow
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.PaddingValues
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
import com.biliscript.android.SpecialAccess
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton

@Composable
internal fun QuickCompanionSettings() {
    val context = LocalContext.current
    val activity = LocalActivity.current
    var mode by remember { mutableStateOf(QuickCompanion.mode(context)) }
    var pending by rememberSaveable { mutableStateOf<BallMode?>(null) }
    var help by rememberSaveable { mutableStateOf<SpecialAccess?>(null) }

    fun select(target: BallMode, request: Boolean = true) {
        val missing = when {
            target != BallMode.OFF && !Settings.canDrawOverlays(context) -> SpecialAccess.OVERLAY
            target == BallMode.AUTO && !QuickCompanion.hasMediaAccess(context) -> SpecialAccess.NOTIFICATIONS
            else -> null
        }
        help = null
        if (missing == null) {
            QuickCompanion.setMode(context, target)
            mode = target
            return
        }
        if (request && missing.open(context)) pending = target else help = missing
    }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        val target = pending
        pending = null
        mode = QuickCompanion.mode(context)
        if (target != null) select(target, request = false)
    }

    val spacing = BiliScriptSpacing.group
    val row = Modifier.padding(horizontal = spacing, vertical = BiliScriptSpacing.related)
    SettingsGroupCard(title = "快捷伴读", contentPadding = PaddingValues(0.dp), subtle = true) {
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
                subtitle = "播放 B 站视频时自动显示悬浮球。通知使用权可访问各应用通知，BiliScript 只使用媒体会话，不读取通知正文。关闭后仍可分享伴读。",
                checked = mode == BallMode.AUTO,
                onCheckedChange = { select(if (it) BallMode.AUTO else BallMode.SHARE) },
                modifier = row,
                testTag = "quick_companion_auto",
                searchKey = "companion.autoDetect"
            )
        }
        help?.let { access ->
            Text(
                text = "尚未获得${access.label}。${access.guidance}",
                color = BiliScriptTheme.colors.textSecondary,
                style = MaterialTheme.typography.bodySmall,
                modifier = row
            )
            if (Build.VERSION.SDK_INT >= 33) {
                BiliSecondaryButton(
                    text = "打开应用信息",
                    onClick = {
                        if (access.openAppInfo(context)) {
                            pending = if (access == SpecialAccess.OVERLAY) BallMode.SHARE else BallMode.AUTO
                        }
                    },
                    modifier = row
                )
            }
        }
        if (Build.VERSION.SDK_INT >= 33 && activity != null) {
            AddQuickSettingsTileButton(
                onClick = { QuickCompanion.addTile(activity) },
                modifier = Modifier.padding(start = spacing, end = spacing, bottom = BiliScriptSpacing.related)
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
