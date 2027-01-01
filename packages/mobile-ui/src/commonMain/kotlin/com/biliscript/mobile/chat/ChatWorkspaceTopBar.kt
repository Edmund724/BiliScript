package com.biliscript.mobile.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliTouchIconButton

@Composable
internal fun ChatWorkspaceTopBar(
    onOpenHistory: () -> Unit,
    onNewConversation: () -> Unit,
    headerAction: (@Composable () -> Unit)?,
    modifier: Modifier = Modifier,
    newConversationLabel: String = "新建对话",
    showNewConversation: Boolean = true,
    center: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        ConversationHistoryButton(onOpenHistory)
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { center() }
        headerAction?.invoke()
        if (showNewConversation) {
            BiliTouchIconButton(
                onClick = onNewConversation,
                contentDescription = newConversationLabel,
                tint = colors.textPrimary,
                modifier = Modifier.testTag("unified_chat_new_button")
            ) {
                NewChatComposeIcon(
                    color = colors.textPrimary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
internal fun ConversationHistoryButton(onOpenHistory: () -> Unit) {
    BiliTouchIconButton(
        onClick = onOpenHistory,
        contentDescription = "全部对话",
        modifier = Modifier.testTag("unified_chat_drawer_button")
    ) {
        AsymmetricDrawerIcon(
            color = BiliScriptTheme.colors.textPrimary,
            modifier = Modifier.size(22.dp)
        )
    }
}

@Composable
private fun AsymmetricDrawerIcon(
    color: Color,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val strokeWidth = 2.dp.toPx()
        val insetX = 2.dp.toPx()
        val topY = size.height * 0.36f
        val bottomY = size.height * 0.64f
        drawLine(
            color = color,
            start = Offset(insetX, topY),
            end = Offset(size.width - insetX, topY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
        drawLine(
            color = color,
            start = Offset(insetX, bottomY),
            end = Offset(insetX + (size.width - insetX * 2f) * 0.62f, bottomY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
    }
}

@Composable
private fun NewChatComposeIcon(
    color: Color,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val strokeWidth = 1.85.dp.toPx()
        val w = size.width
        val h = size.height
        val left = w * 0.14f
        val top = h * 0.20f
        val right = w * 0.80f
        val bottom = h * 0.86f
        val r = w * 0.16f
        val framePath = Path().apply {
            moveTo(w * 0.56f, top)
            lineTo(left + r, top)
            quadraticTo(left, top, left, top + r)
            lineTo(left, bottom - r)
            quadraticTo(left, bottom, left + r, bottom)
            lineTo(right - r, bottom)
            quadraticTo(right, bottom, right, bottom - r)
            lineTo(right, h * 0.44f)
        }
        drawPath(
            path = framePath,
            color = color,
            style = Stroke(
                width = strokeWidth,
                cap = StrokeCap.Round,
                join = StrokeJoin.Round
            )
        )
        drawLine(
            color = color,
            start = Offset(w * 0.46f, h * 0.54f),
            end = Offset(w * 0.86f, h * 0.14f),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
    }
}
