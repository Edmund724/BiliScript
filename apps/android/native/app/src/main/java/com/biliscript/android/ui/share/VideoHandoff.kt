package com.biliscript.android.ui.share

import android.content.ComponentName
import android.util.Log
import android.widget.Toast
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed
import com.biliscript.android.VideoDelivery
import com.biliscript.android.VideoOpenMode
import com.biliscript.android.VideoOpening
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.MAX_SHARE_CHARS
import com.biliscript.android.export.dispatchSummary
import com.biliscript.android.export.excludeReader
import com.biliscript.android.export.pinVideoTarget
import com.biliscript.android.export.summaryText
import com.biliscript.android.model.VideoClip
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.AfterTranscription
import com.biliscript.android.ui.reader.PendingTranscription
import com.biliscript.android.ui.settings.SettingsOption
import com.biliscript.android.ui.settings.SettingsOptionPickerDialog
import com.biliscript.android.ui.settings.rememberVideoTargets
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.UUID

@Composable
internal fun VideoHandoff(
    store: ReaderStore,
    input: String,
    opening: VideoOpening,
    isCurrent: () -> Boolean,
    onRead: (VideoClip?, PendingTranscription?) -> Unit,
    onCancel: () -> Unit,
    onDelivered: (VideoClip) -> Unit
) {
    var clip by remember { mutableStateOf<VideoClip?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableStateOf(0) }
    LaunchedEffect(attempt) {
        val result = store.readForShare(input)
        if (!isCurrent()) return@LaunchedEffect
        result.onSuccess {
            if (it.subtitleBody.isNotEmpty()) {
                clip = it
                return@onSuccess
            }
            val pending = if (it.subtitleFetchState == "empty") {
                PendingTranscription(it.clipKey, AfterTranscription.Delivery(opening))
            } else null
            onRead(it, pending)
        }.onFailure { failed = true }
    }
    val video = clip
    when {
        video != null -> SummaryDelivery(
            clip = video,
            opening = opening,
            isCurrent = isCurrent,
            onCancel = onCancel,
            onRead = { onRead(video, null) },
            onDelivered = { onDelivered(video) }
        )
        failed -> AlertDialog(
            containerColor = BiliScriptTheme.colors.card,
            onDismissRequest = onCancel,
            text = { Text("未能获取字幕，请检查视频链接和网络。", color = BiliScriptTheme.colors.textPrimary) },
            confirmButton = {
                TextButton(onClick = {
                    failed = false
                    attempt++
                }) { Text("重试") }
            },
            dismissButton = { TextButton(onClick = { onRead(null, null) }) { Text("打开字幕页") } }
        )
        else -> AlertDialog(
            containerColor = BiliScriptTheme.colors.card,
            onDismissRequest = onCancel,
            text = { Text("正在获取字幕…", color = BiliScriptTheme.colors.textPrimary) },
            confirmButton = { TextButton(onClick = onCancel) { Text("取消") } }
        )
    }
}

private enum class DeliveryStep { PREPARE, SEND, PICK, TOO_LONG, FILE, FAILED }

@Composable
internal fun SummaryDelivery(
    clip: VideoClip,
    opening: VideoOpening,
    isCurrent: () -> Boolean,
    onCancel: () -> Unit,
    onRead: (() -> Unit)? = null,
    onDelivered: () -> Unit
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var step by remember { mutableStateOf(DeliveryStep.PREPARE) }
    var text by remember { mutableStateOf("") }
    var choice by remember { mutableStateOf(opening) }
    var error by remember { mutableStateOf("") }

    fun fail(message: String) {
        error = message
        step = DeliveryStep.FAILED
    }
    LaunchedEffect(step) {
        try {
            when (step) {
                DeliveryStep.PREPARE -> {
                    text = withContext(Dispatchers.Default) { summaryText(clip, clip.subtitleBody) }
                    when {
                        text.isBlank() -> onCancel()
                        text.length > MAX_SHARE_CHARS -> step = DeliveryStep.TOO_LONG
                        choice.mode == VideoOpenMode.SHARE && choice.delivery == VideoDelivery.PASTE &&
                            choice.target == null -> step = DeliveryStep.PICK
                        else -> step = DeliveryStep.SEND
                    }
                }
                DeliveryStep.SEND -> lifecycle.withResumed {
                    if (!isCurrent()) return@withResumed
                    if (!context.dispatchSummary(text, choice)) {
                        Log.w("VideoShare", "Destination unavailable or signing identity changed")
                        fail("目标应用已更改或不可用，请重新选择应用。")
                        return@withResumed
                    }
                    if (choice.mode == VideoOpenMode.COPY) {
                        Toast.makeText(context, "已复制字幕和提示词", Toast.LENGTH_SHORT).show()
                    }
                    onDelivered()
                }
                DeliveryStep.FILE -> {
                    val file = withContext(Dispatchers.IO) {
                        ArtifactExporter.writeTempExportFile(context, "视频字幕-${UUID.randomUUID()}.txt", text)
                    }
                    lifecycle.withResumed {
                        if (!isCurrent()) return@withResumed
                        val chooser = ArtifactExporter.createShareIntent(context, file, "text/plain", "分享完整字幕和提示词")
                        ArtifactExporter.launchIntentSafely(context, chooser.excludeReader(context))
                        onDelivered()
                    }
                }
                else -> Unit
            }
        } catch (exception: CancellationException) {
            throw exception
        } catch (_: Exception) {
            Log.w("VideoShare", "Could not deliver video subtitles")
            fail("无法交付字幕，请重试或选择其他应用。")
        }
    }
    when (step) {
        DeliveryStep.PICK -> {
            val apps = rememberVideoTargets(VideoDelivery.PASTE)
            SettingsOptionPickerDialog<ComponentName?>(
                title = "复制并打开",
                options = apps.map { SettingsOption<ComponentName?>(it.component, it.label, it.component.packageName) },
                selected = null,
                onSelect = { component ->
                    val target = component?.let { context.pinVideoTarget(it) }
                    if (target == null) fail("目标应用不可用，请重新选择。")
                    else {
                        choice = VideoOpening(VideoOpenMode.SHARE, VideoDelivery.PASTE, target)
                        step = DeliveryStep.SEND
                    }
                },
                onDismiss = onCancel
            )
        }
        DeliveryStep.TOO_LONG -> BiliConfirmDialog(
            title = "字幕过长",
            message = "完整内容不适合直接复制或分享为文本，可改用包含字幕和提示词的 TXT 文件。",
            confirmLabel = "分享 TXT 文件",
            onConfirm = { step = DeliveryStep.FILE },
            onDismiss = onCancel
        )
        DeliveryStep.FAILED -> AlertDialog(
            containerColor = BiliScriptTheme.colors.card,
            onDismissRequest = onCancel,
            text = { Text(error, color = BiliScriptTheme.colors.textPrimary) },
            confirmButton = {
                if (text.length <= MAX_SHARE_CHARS) {
                    TextButton(onClick = { step = DeliveryStep.PICK }) { Text("复制并打开") }
                }
                TextButton(onClick = {
                    choice = VideoOpening()
                    step = if (text.length > MAX_SHARE_CHARS) DeliveryStep.FILE else DeliveryStep.SEND
                }) { Text("重新分享") }
            },
            dismissButton = {
                if (onRead != null) TextButton(onClick = onRead) { Text("打开字幕页") }
                TextButton(onClick = onCancel) { Text("取消") }
            }
        )
        else -> Unit
    }
}
