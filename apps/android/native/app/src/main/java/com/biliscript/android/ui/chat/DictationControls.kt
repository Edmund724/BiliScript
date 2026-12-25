package com.biliscript.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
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
        is DictationState.Recording -> Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin).background(
                if (state.cancelling) colors.dangerSoft else colors.accentSoft,
                RoundedCornerShape(BiliScriptRadius.md)
            ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            RecordingMeter(state, voice.byTap, Modifier.weight(1f))
            if (voice.byTap) {
                BiliTouchIconButton(
                    onClick = { voice.release(discard = false) },
                    contentDescription = "停止录音并转写",
                    tint = colors.tintedAccentText
                ) {
                    Icon(Icons.Outlined.Stop, contentDescription = null, modifier = Modifier.size(21.dp))
                }
            }
        }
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
            if (!voice.byTap) BiliTouchIconButton(
                onClick = voice::cancel,
                contentDescription = "取消语音输入",
                modifier = Modifier.testTag("chat_dictation_cancel")
            ) {
                Icon(Icons.Outlined.Close, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

internal fun Modifier.dictationGestures(
    voice: ChatDictation,
    haptic: HapticFeedback,
    onTap: () -> Unit
): Modifier = pointerInput(voice) {
    val threshold = BiliScriptTouchMin.toPx()
    awaitEachGesture {
        val down = awaitFirstDown()
        down.consume()
        if (voice.active) return@awaitEachGesture
        val tapped = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
            val up = waitForUpOrCancellation()
            up?.consume()
            up != null
        }
        if (tapped != null) {
            if (tapped) onTap()
            return@awaitEachGesture
        }
        voice.start(byTap = false) { haptic.performHapticFeedback(HapticFeedbackType.Confirm) }
        var discard = true
        try {
            while (true) {
                val pointer = awaitPointerEvent().changes.singleOrNull() ?: break
                if (pointer.id != down.id || pointer.isConsumed) break
                pointer.consume()
                val cancel = down.position.y - pointer.position.y >= threshold
                val recording = voice.state as? DictationState.Recording
                if (recording != null && recording.cancelling != cancel) {
                    recording.cancelling = cancel
                    haptic.performHapticFeedback(
                        if (cancel) HapticFeedbackType.GestureThresholdActivate else HapticFeedbackType.SegmentTick
                    )
                }
                if (!pointer.pressed) {
                    discard = cancel
                    break
                }
            }
        } finally {
            voice.release(discard)
        }
    }
}

@Composable
private fun RecordingMeter(recording: DictationState.Recording, byTap: Boolean, modifier: Modifier) {
    val colors = BiliScriptTheme.colors
    val tint = if (recording.cancelling) colors.danger else colors.tintedAccentText
    val elapsed = recording.seconds
    val remaining = recording.platform.maxSeconds - elapsed
    Column(
        modifier = modifier.padding(horizontal = BiliScriptSpacing.item),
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
        if (!byTap) Text(
            text = if (recording.cancelling) "松手取消" else "松手转写，上滑取消",
            style = MaterialTheme.typography.bodySmall,
            color = tint
        )
    }
}
