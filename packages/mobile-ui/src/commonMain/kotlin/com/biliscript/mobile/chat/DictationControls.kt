package com.biliscript.mobile.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularNumberStyle

@Composable
internal fun ChatComposerEditor(
    editor: TextFieldState,
    placeholder: String,
    sendKeys: ChatSendKeys,
    voice: ChatDictation?,
    inputTag: String,
    editorModifier: Modifier = sendKeys.modifier,
    imeVisible: Boolean = WindowInsets.ime.getBottom(LocalDensity.current) > 0,
    focusRequester: FocusRequester = remember { FocusRequester() }
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val keyboard = LocalSoftwareKeyboardController.current
    val consent = voice?.state as? DictationState.Consent
    if (voice != null && consent != null) {
        BiliConfirmDialog(
            title = "使用语音输入",
            message = consent.platform.notice,
            confirmLabel = "同意并继续",
            onConfirm = voice::confirm,
            onDismiss = voice::cancel
        )
    }
    val empty = editor.text.isEmpty()
    val dictating = voice?.active == true
    val holdEnabled = voice != null && empty && !imeVisible
    var holding by remember(voice) { mutableStateOf(false) }
    val placeholderText = when {
        voice?.promptAgain == true && imeVisible -> "请再次点麦克风说话"
        voice?.promptAgain == true -> "请再次按住输入框说话"
        holdEnabled -> "可按住 转文字"
        else -> placeholder
    }
    fun startByTap() {
        voice?.start(byTap = true) { haptic.performHapticFeedback(HapticFeedbackType.Confirm) }
    }

    val holdTint = if (holding) Modifier.background(colors.hoverFill, RoundedCornerShape(BiliScriptRadius.md)) else Modifier
    Box(Modifier.fillMaxWidth().then(holdTint), contentAlignment = Alignment.CenterStart) {
        // 保留同一个编辑器和输入连接，点按录音时键盘才不会收起。
        Row(
            modifier = if (dictating) Modifier.alpha(0f).clearAndSetSemantics {} else Modifier,
            verticalAlignment = Alignment.CenterVertically
        ) {
            ChatEditor(
                editor = editor,
                placeholderText = placeholderText,
                sendKeys = sendKeys,
                dictating = dictating,
                inputTransformation = InputTransformation {
                    if (voice?.active == true) revertAllChanges()
                },
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = BiliScriptTouchMin)
                    .padding(horizontal = BiliScriptSpacing.detail)
                    .focusRequester(focusRequester)
                    .then(editorModifier)
                    .semantics {
                        if (holdEnabled) {
                            customActions = listOf(CustomAccessibilityAction("开始录音") {
                                startByTap()
                                true
                            })
                        }
                    }
                    .testTag(inputTag)
            )
            if (voice != null && empty && imeVisible && !dictating) {
                BiliTouchIconButton(
                    contentDescription = "开始录音",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("chat_dictation_toggle"),
                    onClick = ::startByTap
                ) {
                    Icon(ReaderIcons.mic, contentDescription = null, modifier = Modifier.size(21.dp))
                }
            }
        }
        if (voice != null && (holdEnabled || dictating)) {
            Box(Modifier.matchParentSize().dictationGestures(voice, haptic, onHold = { holding = it }) {
                focusRequester.requestFocus()
                keyboard?.show()
            })
            if (dictating) DictationControls(voice)
        }
    }
}

@Composable
private fun DictationControls(voice: ChatDictation) {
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
                    Icon(ReaderIcons.stop, contentDescription = null, modifier = Modifier.size(21.dp))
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
                    onClick = voice::retry,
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
                Icon(ReaderIcons.close, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

private fun Modifier.dictationGestures(
    voice: ChatDictation,
    haptic: HapticFeedback,
    onHold: (Boolean) -> Unit,
    onTap: () -> Unit
): Modifier = pointerInput(voice) {
    val threshold = BiliScriptTouchMin.toPx()
    awaitEachGesture {
        val down = awaitFirstDown()
        down.consume()
        if (voice.active) return@awaitEachGesture
        onHold(true)
        val tapped = try {
            withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                val up = waitForUpOrCancellation()
                up?.consume()
                up != null
            }
        } finally {
            onHold(false)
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
