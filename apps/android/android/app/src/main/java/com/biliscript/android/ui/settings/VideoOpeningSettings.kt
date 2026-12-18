package com.biliscript.android.ui.settings

import android.content.ComponentName
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.VideoDelivery
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.export.TargetApp
import com.biliscript.android.export.pinVideoTarget
import com.biliscript.android.export.videoTargets
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliConfirmDialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun rememberVideoTargets(delivery: VideoDelivery): List<TargetApp> {
    val context = LocalContext.current
    return key(delivery) {
        val apps by produceState(emptyList<TargetApp>()) {
            value = withContext(Dispatchers.IO) { context.videoTargets(delivery) }
        }
        apps
    }
}

@Composable
internal fun VideoOpeningSettings(store: ReaderStore) {
    val current by store.videoOpening.collectAsState()
    val opening = current ?: return
    val context = LocalContext.current
    SettingsGroupCard(title = "打开视频") {
        SettingsPickerRow(
            title = "视频打开方式",
            options = VideoOpenMode.entries.map { SettingsOption(it, it.label) },
            selected = opening.mode,
            onSelect = { store.setVideoOpening(opening.copy(mode = it)) },
            testTag = "settings_video_open_mode"
        )
        if (opening.mode != VideoOpenMode.SHARE) return@SettingsGroupCard
        SettingsDivider()
        SettingsPickerRow(
            title = "交付方式",
            options = VideoDelivery.entries.map { SettingsOption(it, it.label) },
            selected = opening.delivery,
            onSelect = {
                if (it != opening.delivery) store.setVideoOpening(opening.copy(delivery = it, target = null))
            },
            testTag = "settings_video_delivery"
        )
        SettingsDivider()
        val apps = rememberVideoTargets(opening.delivery)
        var pending by remember(opening) { mutableStateOf<TargetApp?>(null) }
        val component = opening.target?.component
        SettingsPickerRow(
            title = "目标应用",
            options = listOf(SettingsOption<ComponentName?>(null, "每次询问")) +
                apps.map { SettingsOption<ComponentName?>(it.component, it.label, it.component.packageName) },
            selected = component,
            valueBelowTitle = component?.let { chosen ->
                apps.firstOrNull { it.component == chosen }?.label ?: "应用不可用，请重新选择"
            },
            onSelect = { choice ->
                if (choice == null) store.setVideoOpening(opening.copy(target = null))
                else pending = apps.firstOrNull { it.component == choice }
            },
            testTag = "settings_video_target"
        )
        pending?.let { app ->
            val action = if (opening.delivery == VideoDelivery.SEND) "将字幕和提示词发给" else "复制字幕和提示词并打开"
            BiliConfirmDialog(
                title = "使用${app.label}？",
                message = "打开视频时会自动$action${app.label}（${app.component.packageName}）。其他应用分享或传入视频链接也会触发此操作。",
                confirmLabel = "确认使用",
                onConfirm = {
                    val target = context.pinVideoTarget(app.component)
                    if (target != null) store.setVideoOpening(opening.copy(target = target))
                    else Toast.makeText(context, "应用不可用，请重新选择。", Toast.LENGTH_SHORT).show()
                    pending = null
                },
                onDismiss = { pending = null }
            )
        }
    }
}
