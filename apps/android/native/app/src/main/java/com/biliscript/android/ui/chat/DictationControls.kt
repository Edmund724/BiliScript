package com.biliscript.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle

@Composable
internal fun DictationControls(voice: ChatDictation) {
    val colors = BiliScriptTheme.colors
    when (val state = voice.state) {
        is DictationState.Ready, is DictationState.Recording -> HoldToSpeak(voice, state as? DictationState.Recording)
        is DictationState.Review -> Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
            Text(
                text = state.error ?: "已录满 ${state.platform.maxSeconds} 秒，确认后转写。",
                color = if (state.error == null) colors.textSecondary else colors.warn,
                style = MaterialTheme.typography.bodySmall
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                BiliSecondaryButton("放弃", voice::cancel, Modifier.weight(1f))
                BiliPrimaryButton(
                    text = if (state.error == null) "确认转写" else "重试",
                    onClick = { voice.transcribe(state.platform, state.pcm) },
                    modifier = Modifier.weight(1f)
                )
            }
        }
        else -> Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = if (state is DictationState.Transcribing) "正在转写" else "正在准备语音输入",
                color = colors.textSecondary,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f)
            )
            BiliTouchIconButton(
                onClick = voice::cancel,
                contentDescription = "取消语音输入",
                modifier = Modifier.testTag("chat_dictation_cancel")
            ) {
                Icon(Icons.Outlined.Close, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun HoldToSpeak(voice: ChatDictation, recording: DictationState.Recording?) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    fun startRecording() = voice.press { haptic.performHapticFeedback(HapticFeedbackType.Confirm) }

    val cancelling = recording?.cancelling == true
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .background(
                if (cancelling) colors.dangerSoft else colors.accentSoft,
                RoundedCornerShape(BiliScriptRadius.md)
            )
            .testTag("chat_dictation_hold")
            .semantics(mergeDescendants = true) {
                role = Role.Button
                onClick(if (recording == null) "开始录音" else "结束录音并转写") {
                    if (recording == null) startRecording() else voice.release(recording, false)
                    true
                }
            }
            .pointerInput(voice) {
                val threshold = BiliScriptTouchMin.toPx()
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val current = startRecording() ?: return@awaitEachGesture
                    var discard = true
                    try {
                        while (true) {
                            val pointer = awaitPointerEvent().changes.singleOrNull() ?: break
                            if (pointer.id != down.id || pointer.isConsumed) break
                            pointer.consume()
                            val cancel = down.position.y - pointer.position.y >= threshold
                            if (current.cancelling != cancel) {
                                current.cancelling = cancel
                                haptic.performHapticFeedback(
                                    if (cancel) HapticFeedbackType.GestureThresholdActivate else HapticFeedbackType.SegmentTick
                                )
                            }
                            if (!pointer.pressed) {
                                discard = current.cancelling
                                break
                            }
                        }
                    } finally {
                        voice.release(current, discard)
                    }
                }
            },
        contentAlignment = Alignment.Center
    ) {
        if (recording == null) {
            Text("按住 说话", color = colors.tintedAccentText, style = MaterialTheme.typography.titleMedium)
        } else {
            RecordingMeter(recording)
        }
    }
}

@Composable
private fun RecordingMeter(recording: DictationState.Recording) {
    val colors = BiliScriptTheme.colors
    val tint = if (recording.cancelling) colors.danger else colors.tintedAccentText
    val elapsed = recording.seconds
    val remaining = recording.platform.maxSeconds - elapsed
    Column(
        modifier = Modifier.padding(horizontal = BiliScriptSpacing.item),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Canvas(Modifier.weight(1f).height(20.dp)) {
                val levels = recording.levels
                val spacing = size.width / levels.size
                levels.forEachIndexed { index, level ->
                    val x = (index + 0.5f) * spacing
                    val dy = level * size.height * 0.45f
                    drawLine(
                        tint, Offset(x, center.y - dy), Offset(x, center.y + dy),
                        strokeWidth = minOf(2.dp.toPx(), spacing * 0.6f), cap = StrokeCap.Round
                    )
                }
            }
            Text(
                text = if (remaining <= 10) "剩余 ${remaining} 秒" else "${elapsed / 60}:${(elapsed % 60).toString().padStart(2, '0')}",
                style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                color = if (remaining <= 10) colors.warn else tint
            )
        }
        Text(
            text = if (recording.cancelling) "松手取消" else "松手转写，上滑取消",
            style = MaterialTheme.typography.bodySmall,
            color = tint
        )
    }
}
