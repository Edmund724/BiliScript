package com.biliscript.mobile.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.IconControl
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder

@Composable
internal fun ChatComposerCard(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = BiliScriptSpacing.detail,
                bottom = BiliScriptSpacing.related
            )
            .testTag("reader_chat_input_bar"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .testTag("chat_composer_card"),
            shape = RoundedCornerShape(if (colors.isEditorial) 18.dp else 24.dp),
            border = if (colors.canvas == colors.card) biliSurfaceBorder(colors) else null,
            color = if (colors.isDark) colors.elevated else colors.card
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = BiliScriptSpacing.item,
                        end = BiliScriptSpacing.item,
                        top = BiliScriptSpacing.item,
                        bottom = BiliScriptSpacing.detail
                    ),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                content()
            }
        }
    }
}

@Composable
internal fun ChatEditor(
    editor: TextFieldState,
    placeholderText: String,
    sendKeys: ChatSendKeys,
    modifier: Modifier,
    dictating: Boolean = false,
    inputTransformation: InputTransformation? = null
) {
    val colors = BiliScriptTheme.colors
    val empty = editor.text.isEmpty()
    BasicTextField(
        state = editor,
        inputTransformation = inputTransformation,
        modifier = modifier,
        lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.textPrimary),
        cursorBrush = SolidColor(colors.accent),
        keyboardOptions = sendKeys.options,
        onKeyboardAction = sendKeys.handler,
        decorator = { innerTextField ->
            Box(
                modifier = Modifier.fillMaxWidth().padding(vertical = BiliScriptSpacing.detail),
                contentAlignment = Alignment.CenterStart
            ) {
                if (empty && !dictating) {
                    Text(
                        text = placeholderText,
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                innerTextField()
            }
        }
    )
}

@Composable
internal fun ChatSendControls(
    hasPayload: Boolean,
    busy: Boolean,
    onStop: (() -> Unit)?,
    onSend: (Boolean?) -> Unit,
    steerByDefault: Boolean? = null,
    sendTag: String = "reader_chat_send",
    stopTag: String = "reader_chat_stop"
) {
    val colors = BiliScriptTheme.colors
    val showFollowUps = steerByDefault != null && hasPayload
    if (onStop != null) {
        IconControl(
            label = "停止生成",
            interactive = true,
            modifier = Modifier
                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                .clip(CircleShape)
                .semantics {
                    contentDescription = "停止生成"
                    role = Role.Button
                    stateDescription = "处理中"
                }
                .clickable(role = Role.Button) { onStop() }
                .testTag(stopTag)
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(colors.dangerSoft)
            ) {
                Icon(
                    imageVector = ReaderIcons.stop,
                    contentDescription = null,
                    tint = colors.danger,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
    if (showFollowUps) {
        BiliTouchIconButton(
            onClick = { onSend(!steerByDefault) },
            contentDescription = if (steerByDefault) "排队" else "立即发送",
            tint = colors.textSecondary,
            modifier = Modifier.testTag("reader_chat_send_opposite")
        ) {
            Icon(
                if (steerByDefault) ReaderIcons.schedule else ReaderIcons.arrowUpward,
                contentDescription = null,
                modifier = Modifier.size(18.dp)
            )
        }
    }
    if (onStop == null || showFollowUps) {
        val queue = steerByDefault == false
        val label = when {
            queue -> "排队"
            showFollowUps -> "立即发送"
            else -> "发送提问"
        }
        val canSend = hasPayload && !busy
        val trueDisabled = !hasPayload && !busy
        val circleBg = if (trueDisabled) colors.surface2 else colors.accent
        val iconTint = if (trueDisabled) colors.textFaint else colors.onAccent
        IconControl(
            label = label,
            interactive = canSend,
            modifier = Modifier
                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
                .clip(CircleShape)
                .semantics {
                    contentDescription = label
                    role = Role.Button
                    if (busy) stateDescription = "处理中"
                }
                .clickable(enabled = canSend, role = Role.Button) { onSend(steerByDefault) }
                .testTag(sendTag)
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(circleBg)
            ) {
                Icon(
                    imageVector = if (queue) ReaderIcons.schedule else ReaderIcons.arrowUpward,
                    contentDescription = null,
                    tint = iconTint,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}
