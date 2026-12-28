package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.reader.AsrProgressBar
import com.biliscript.mobile.reader.SubtitlePane
import com.biliscript.mobile.settings.VideoOpenMode
import com.biliscript.mobile.theme.*
import kotlinx.serialization.json.*

internal class TranscriptionFrame(
    val attempt: TranscriptionAttempt,
    val message: String,
    val fraction: Double?,
    val completed: Int,
    val total: Int?,
    val cues: List<Cue>
)

internal class TranscriptionAttempt(val clipKey: String, val videoUrl: String?) {
    private var completed = 0
    private var totalKnown = false

    fun frame(status: JsonObject): TranscriptionFrame? {
        val preview = status["preview"] as? JsonObject
        val count = (preview?.get("completedChunkIndices") as? JsonArray)?.size ?: 0
        val total = (preview?.get("totalChunks") as? JsonPrimitive)?.intOrNull?.takeIf { it > 0 }
        // 缓存回调可能晚于下一片或总片数通知，不能让已知进度倒退。
        if (count < completed || (count == completed && totalKnown && total == null)) return null
        completed = count
        totalKnown = total != null
        val islands = (preview?.get("islands") as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
        val cues = islands.sortedWith(
            compareBy<JsonObject> { (it["startSec"] as? JsonPrimitive)?.doubleOrNull ?: 0.0 }
                .thenBy { (it["startChunkIndex"] as? JsonPrimitive)?.intOrNull ?: 0 }
        ).flatMap { island ->
            val items = island["items"] as? JsonArray ?: return@flatMap emptyList()
            // 预览缺项不应中断正式转写或触发再次上传。
            runCatching { items.cues() }.getOrNull().orEmpty()
        }.filter { it.from.isFinite() && it.from >= 0.0 && it.content.isNotBlank() }
        return TranscriptionFrame(
            this, status.string("message"),
            (status["fraction"] as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() },
            count, total, cues
        )
    }
}

@Composable
internal fun TranscriptionPreview(
    frame: TranscriptionFrame, destination: VideoOpenMode,
    onOpenVideo: (Double) -> Unit, onStop: () -> Unit
) {
    if (frame.cues.isEmpty()) return
    var open by remember(frame.attempt) { mutableStateOf(false) }
    var stopping by remember(frame.attempt) { mutableStateOf(false) }
    var query by remember(frame.attempt) { mutableStateOf("") }
    BiliSecondaryButton(
        "预览转写字幕", onClick = { open = true }, enabled = !stopping,
        modifier = Modifier.fillMaxWidth().padding(top = BiliScriptSpacing.related).testTag("transcription_preview")
    )
    if (!open) return
    val dismiss = { open = false }
    Dialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var linkFailed by remember { mutableStateOf(false) }
        Surface(
            modifier = Modifier.widthIn(max = 560.dp).fillMaxSize().testTag("transcription_preview_dialog"),
            color = BiliScriptTheme.colors.canvas
        ) {
            Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                BiliSeamlessTopBar(
                    title = "转写预览", applyStatusBarPadding = false,
                    leading = {
                        BiliFloatingBackButton(
                            onClick = dismiss, contentDescription = "收起预览",
                            modifier = Modifier.testTag("transcription_preview_close")
                        )
                    }
                )
                CompositionLocalProvider(LocalBottomOverlayPadding provides 0.dp) {
                    SubtitlePane(
                        clipKey = frame.attempt.clipKey, trackId = "asr", cues = frame.cues,
                        translated = false, translationAvailable = false, isStreamingPreview = true,
                        previewLabel = when (destination) {
                            VideoOpenMode.READER -> "转写完成后打开阅读器"
                            VideoOpenMode.COPY -> "转写完成后复制字幕和总结要求"
                            VideoOpenMode.SHARE -> "转写完成后打开系统分享"
                        },
                        query = query, onQueryChange = { query = it },
                        selection = null, highlighted = emptySet(), actions = {}, selectionActions = {},
                        onJump = { index -> linkFailed = runCatching { onOpenVideo(frame.cues[index].from) }.isFailure },
                        status = { (if (stopping) "正在停止转写…" else frame.message) to BiliStatusTone.ACCENT },
                        statusAction = {
                            BiliDangerButton(
                                text = "停止", enabled = !stopping,
                                onClick = {
                                    stopping = true
                                    onStop()
                                },
                                modifier = Modifier.padding(start = BiliScriptSpacing.related)
                                    .testTag("subtitle_asr_cancel_button")
                            )
                        },
                        beforeSearch = {
                            AsrProgressBar(frame.fraction, Modifier.testTag("subtitle_asr_progress_bar"))
                            if (frame.total != null) {
                                Text(
                                    "已完成 ${frame.completed}/${frame.total} 个片段",
                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                    color = BiliScriptTheme.colors.textSecondary,
                                    modifier = Modifier.testTag("subtitle_asr_chunk_progress")
                                )
                            }
                            if (linkFailed) BiliStatusDot("无法打开原视频，请检查链接和浏览器。", BiliStatusTone.WARN)
                        }
                    )
                }
            }
        }
    }
}
