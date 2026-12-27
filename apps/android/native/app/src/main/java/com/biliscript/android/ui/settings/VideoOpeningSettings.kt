package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsDivider
import com.biliscript.mobile.settings.SettingsPickerRow
import com.biliscript.mobile.settings.SettingsSegmentedField
import android.content.ComponentName
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.core.graphics.drawable.toBitmap
import com.biliscript.android.R
import com.biliscript.android.VideoDelivery
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.export.TargetApp
import com.biliscript.android.export.pinVideoTarget
import com.biliscript.android.export.videoTargets
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSegmentOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val aiPackages = setOf(
    "com.tencent.hunyuan.app.chat", "com.miui.voiceassist", "com.deepseek.chat",
    "com.larus.nova", "com.aliyun.tongyi", "com.openai.chatgpt",
    "com.google.android.apps.bard", "com.anthropic.claude"
)

private val aiLabels = setOf(
    "问小爱", "超级小爱", "小爱同学", "元宝", "腾讯元宝", "豆包", "千问", "通义千问",
    "deepseek", "kimi", "chatgpt", "gemini", "claude", "copilot", "grok", "perplexity"
)

internal fun List<TargetApp>.withAssistantsFirst(): List<TargetApp> {
    val (assistants, others) = partition {
        it.component.packageName in aiPackages || it.label.trim().lowercase() in aiLabels
    }
    return assistants + others
}

internal fun videoTargetOptions(apps: List<TargetApp>): List<SettingsOption<ComponentName?>> {
    return buildList {
        add(SettingsOption(null, "每次询问") { VideoTargetIcon(null) })
        for (app in apps) {
            add(SettingsOption(app.component, app.label) { VideoTargetIcon(app.component) })
        }
    }
}

@Composable
private fun VideoTargetIcon(component: ComponentName?) {
    val size = 32.dp
    val modifier = Modifier.size(size)
    val tint = BiliScriptTheme.colors.textSecondary
    if (component == null) {
        Icon(painterResource(R.drawable.ms_help), contentDescription = null, modifier = modifier, tint = tint)
        return
    }
    val packageManager = LocalContext.current.packageManager
    val pixels = with(LocalDensity.current) { size.roundToPx() }
    val icon by produceState<ImageBitmap?>(null, component, pixels) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                packageManager.getActivityIcon(component).toBitmap(pixels, pixels).asImageBitmap()
            }.getOrNull()
        }
    }
    val bitmap = icon
    if (bitmap == null) {
        Icon(painterResource(R.drawable.ms_apps), contentDescription = null, modifier = modifier, tint = tint)
    } else {
        Image(bitmap, contentDescription = null, modifier = modifier.testTag("video_target_icon"))
    }
}

@Composable
internal fun rememberVideoTargets(delivery: VideoDelivery): List<TargetApp> {
    val context = LocalContext.current
    return key(delivery) {
        val apps by produceState(emptyList<TargetApp>()) {
            value = withContext(Dispatchers.IO) { context.videoTargets(delivery).withAssistantsFirst() }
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
        SettingsSegmentedField(
            title = "视频打开方式",
            options = VideoOpenMode.entries.map { BiliSegmentOption(it, it.label) },
            selected = opening.mode,
            onSelect = { store.setVideoOpening(opening.copy(mode = it)) },
            testTag = "settings_video_open_mode_segment",
            searchKey = "overview.videoOpenMode"
        )
        if (opening.mode != VideoOpenMode.SHARE) return@SettingsGroupCard
        SettingsDivider()
        SettingsSegmentedField(
            title = "交付方式",
            options = VideoDelivery.entries.map { BiliSegmentOption(it, it.label) },
            selected = opening.delivery,
            onSelect = {
                if (it != opening.delivery) store.setVideoOpening(opening.copy(delivery = it, target = null))
            },
            testTag = "settings_video_delivery_segment",
            searchKey = "overview.videoDelivery"
        )
        SettingsDivider()
        val apps = rememberVideoTargets(opening.delivery)
        var pending by remember(opening) { mutableStateOf<TargetApp?>(null) }
        val component = opening.target?.component
        SettingsPickerRow(
            title = "目标应用",
            options = remember(apps) { videoTargetOptions(apps) },
            selected = component,
            valueBelowTitle = component?.let { chosen ->
                apps.firstOrNull { it.component == chosen }?.label ?: "应用不可用，请重新选择"
            },
            onSelect = { choice ->
                if (choice == null) store.setVideoOpening(opening.copy(target = null))
                else pending = apps.firstOrNull { it.component == choice }
            },
            testTag = "settings_video_target",
            searchKey = "overview.videoTarget"
        )
        pending?.let { app ->
            val action = when (opening.delivery) {
                VideoDelivery.SEND -> "会自动把字幕和总结要求发给 ${app.label}。"
                VideoDelivery.PASTE -> "会自动复制字幕和总结要求，再打开 ${app.label}。请手动粘贴并发送。"
            }
            BiliConfirmDialog(
                title = "以后都用 ${app.label} 总结视频？",
                message = "打开视频或从其他应用分享视频链接时，$action",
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
