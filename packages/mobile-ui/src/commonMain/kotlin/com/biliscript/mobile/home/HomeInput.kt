package com.biliscript.mobile.home

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSeamlessTopBar
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.rememberBoundTextFieldState
import com.biliscript.mobile.theme.safeTopPadding

@Composable
internal fun HomeTitleHeader(
    actions: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier
) {
    if (actions == null) {
        BiliSeamlessTopBar(
            title = "BiliScript",
            titleStyle = BiliScriptTheme.typography.brand,
            titleTestTag = "home_brand_title",
            modifier = modifier
        )
        return
    }
    FlowRow(
        modifier = modifier.fillMaxWidth().safeTopPadding().padding(vertical = BiliScriptSpacing.detail),
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Box(Modifier.heightIn(min = BiliScriptTouchMin), contentAlignment = Alignment.CenterStart) {
            Text(
                text = "BiliScript",
                style = BiliScriptTheme.typography.brand,
                color = BiliScriptTheme.colors.textPrimary,
                modifier = Modifier.testTag("home_brand_title")
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically) { actions() }
    }
}

@Composable
internal fun HomeOmniBar(
    videoInput: String,
    onVideoInputChange: (String) -> Unit,
    openingSource: OpeningSource?,
    errorMessage: String?,
    onSubmitInput: (String) -> Unit,
    onPasteClipboard: (() -> Unit)?,
    readOnly: Boolean,
    onForward: ((String) -> Unit)?,
    onCancel: (() -> Unit)?,
    progress: String?,
    onTranscribe: (() -> Unit)?,
    mode: VideoOpenMode,
    tags: HomeTags
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val isFocused by interactionSource.collectIsFocusedAsState()
    val busy = openingSource != null
    val pasteBusy = openingSource == OpeningSource.CLIPBOARD
    val openBusy = openingSource == OpeningSource.INPUT
    val field = rememberBoundTextFieldState(videoInput, onVideoInputChange)
    val hasInput = field.text.isNotBlank()
    fun submit() {
        keyboard?.hide()
        onSubmitInput(field.text.toString())
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .biliSurfaceShadow(cornerRadius = 28.dp)
                .clip(CircleShape)
                .background(colors.card)
                .border(
                    border = biliSurfaceBorder(
                        colors = colors,
                        focused = isFocused
                    ),
                    shape = CircleShape
                )
                .padding(
                    start = BiliScriptSpacing.group,
                    end = BiliScriptSpacing.detail,
                    top = BiliScriptSpacing.detail,
                    bottom = BiliScriptSpacing.detail
                ),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = ReaderIcons.link,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart
            ) {
                BasicTextField(
                    state = field,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag(tags.input),
                    readOnly = readOnly,
                    enabled = !busy,
                    lineLimits = TextFieldLineLimits.SingleLine,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.accent),
                    interactionSource = interactionSource,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    onKeyboardAction = { submit() },
                    decorator = { innerTextField ->
                        if (field.text.isEmpty()) {
                            Text(
                                text = "粘贴 B 站链接、短链或 BV 号",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textFaint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        innerTextField()
                    }
                )
            }
            Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))

            if (!hasInput && onPasteClipboard != null && !readOnly) {
                val neutralPillBg = if (colors.isDark) colors.surface3 else colors.surface2
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .heightIn(min = BiliScriptTouchMin)
                        .clip(CircleShape)
                        .semantics {
                            if (pasteBusy) stateDescription = "处理中"
                        }
                        .clickable(
                            enabled = !busy,
                            role = Role.Button,
                            onClick = {
                                keyboard?.hide()
                                onPasteClipboard()
                            }
                        )
                        .padding(horizontal = BiliScriptSpacing.detail)
                        .testTag("home_paste_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .height(40.dp)
                            .clip(CircleShape)
                            .background(neutralPillBg)
                            .padding(horizontal = BiliScriptSpacing.group)
                    ) {
                        if (pasteBusy) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(15.dp),
                                strokeWidth = 1.8.dp,
                                color = colors.accent
                            )
                        } else {
                            Text(
                                text = "粘贴",
                                style = MaterialTheme.typography.labelLarge,
                                color = if (busy) colors.textFaint else colors.textPrimary,
                                maxLines = 1
                            )
                        }
                    }
                }
            } else if (hasInput) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    if (!busy && !readOnly) {
                        BiliTouchIconButton(
                            onClick = { onVideoInputChange("") },
                            contentDescription = "清空输入",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = ReaderIcons.close,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(BiliScriptTouchMin)
                            .clip(CircleShape)
                            .semantics {
                                contentDescription = if (mode == VideoOpenMode.READER) "打开伴读" else mode.label
                                if (openBusy) stateDescription = "处理中"
                            }
                            .clickable(
                                enabled = !busy,
                                role = Role.Button,
                                onClick = ::submit
                            )
                            .testTag(tags.open)
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(if (busy && !openBusy) colors.surface3 else colors.accent)
                        ) {
                            if (openBusy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = colors.onAccent
                                )
                            } else {
                                Icon(
                                    imageVector = ReaderIcons.arrowUpward,
                                    contentDescription = null,
                                    tint = colors.onAccent,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }
        }

        if (busy && onCancel != null) {
            Spacer(Modifier.height(BiliScriptSpacing.related))
            BiliSecondaryButton(
                text = if (progress == null) "取消读取" else "停止转写",
                onClick = onCancel,
                modifier = Modifier.fillMaxWidth().testTag("home_cancel")
            )
        } else if (!busy && onForward != null) {
            Spacer(Modifier.height(BiliScriptSpacing.related))
            BiliSecondaryButton(
                text = if (mode == VideoOpenMode.READER) VideoOpenMode.SHARE.label else "在应用内打开",
                onClick = {
                    keyboard?.hide()
                    onForward(field.text.toString())
                },
                modifier = Modifier.fillMaxWidth().testTag("forward")
            )
        }

        if (errorMessage != null) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(BiliScriptRadius.md))
                    .background(colors.warnSoft)
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                    .testTag(tags.error)
                    .semantics(mergeDescendants = true) {}
            ) {
                Text(
                    text = errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.warn
                )
            }
        }
        if (progress != null) {
            Spacer(Modifier.height(BiliScriptSpacing.related))
            BiliStatusDot(progress, tone = BiliStatusTone.ACCENT)
        }
        if (!busy && onTranscribe != null) {
            Spacer(Modifier.height(BiliScriptSpacing.related))
            BiliPrimaryButton("语音转写", onTranscribe, Modifier.fillMaxWidth().testTag("transcribe"))
        }
    }
}
