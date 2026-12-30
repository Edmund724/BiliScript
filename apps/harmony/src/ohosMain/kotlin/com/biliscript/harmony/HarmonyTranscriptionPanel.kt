package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.core.AsrProgressFrame
import com.biliscript.mobile.reader.AsrProgressBar
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.theme.*

internal data class HarmonyTranscriptionState(
    val frame: AsrProgressFrame? = null,
    val running: Boolean = false,
    val title: String? = null
)

@Composable
internal fun HarmonyTranscriptionPanel(
    state: HarmonyTranscriptionState,
    snapshot: HarmonyAsrSnapshot,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onSettings: () -> Unit,
    hasModel: Boolean = false,
    onAsk: ((ChatComposerDraft) -> Unit)? = null,
    onSummarize: (() -> Unit)? = null,
    onCopy: (() -> Unit)? = null,
    onShare: (() -> Unit)? = null
) {
    val frame = state.frame
    var question by rememberSaveable(state.title) { mutableStateOf("") }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        state.title?.let {
            Text(it, style = MaterialTheme.typography.titleSmall, color = BiliScriptTheme.colors.textPrimary, maxLines = 2)
        }
        if (state.running) {
            BiliStatusDot(frame?.message ?: "正在获取音轨…", BiliStatusTone.ACCENT)
            AsrProgressBar(frame?.fraction, Modifier.testTag("harmony_asr_progress"))
        }
        frame?.preview?.flattenedCues?.takeLast(3)?.forEach { cue ->
            Text(
                formatTimestampSeconds(cue.from) + "  " + cue.content,
                style = MaterialTheme.typography.bodyMedium,
                color = BiliScriptTheme.colors.textPrimary,
                maxLines = 2
            )
        }
        when {
            state.running -> BiliDangerButton("停止转写", onStop, Modifier.testTag("harmony_asr_stop"))
            snapshot.canAutoTranscribe -> {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    BiliSecondaryButton(
                        if (frame != null) "重试转写" else "转写当前分 P",
                        onStart, Modifier.weight(1f).testTag("harmony_asr_start")
                    )
                    if (onSummarize != null && hasModel) {
                        BiliSecondaryButton(
                            "生成概览", onSummarize, Modifier.weight(1f).testTag("harmony_asr_summarize")
                        )
                    }
                }
                if (onCopy != null && onShare != null) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliSecondaryButton("复制字幕", onCopy, Modifier.weight(1f).testTag("harmony_asr_copy"))
                        BiliSecondaryButton("分享字幕", onShare, Modifier.weight(1f).testTag("harmony_asr_share"))
                    }
                }
                if (onAsk != null && hasModel) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliInputField(
                            question, { question = it }, "直接提问，转写后自动发送",
                            Modifier.weight(1f).testTag("harmony_asr_question")
                        )
                        BiliPrimaryButton(
                            "提问",
                            onClick = {
                                val text = question.trim()
                                if (text.isNotEmpty()) {
                                    question = ""
                                    onAsk(ChatComposerDraft(text))
                                }
                            },
                            enabled = question.isNotBlank(),
                            modifier = Modifier.testTag("harmony_asr_ask")
                        )
                    }
                }
            }
            else -> BiliSecondaryButton(
                if (snapshot.requiresBillingConfirm) "前往设置确认计费" else "配置语音识别",
                onSettings, Modifier.testTag("harmony_asr_setup")
            )
        }
    }
}
