package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow

@Composable
internal fun ChatCostGuardDialog(message: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    BiliConfirmDialog(
        title = "费用确认",
        message = message,
        confirmLabel = "确认继续",
        onConfirm = onConfirm,
        onDismiss = onDismiss,
        modifier = Modifier.testTag("chat_cost_guard_dialog")
    )
}

@Composable
internal fun ChatMessages(
    listState: LazyListState,
    follow: ChatFollowState,
    hasMessages: Boolean,
    modifier: Modifier = Modifier,
    content: LazyListScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    val highContrast = LocalVisualPreferences.current.highContrast
    val reducedMotion = LocalVisualPreferences.current.reducedMotion
    val topFadeAlpha by animateFloatAsState(
        targetValue = if (listState.canScrollBackward) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else tween(durationMillis = 160),
        label = "chat_messages_top_fade_alpha"
    )
    val bottomFadeAlpha by animateFloatAsState(
        targetValue = if (listState.canScrollForward) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else tween(durationMillis = 160),
        label = "chat_messages_bottom_fade_alpha"
    )
    val topFadeBrush = remember(colors.canvas) {
        Brush.verticalGradient(0f to colors.canvas, 1f to colors.canvas.copy(alpha = 0f))
    }
    val bottomFadeBrush = remember(colors.canvas) {
        Brush.verticalGradient(0f to colors.canvas.copy(alpha = 0f), 1f to colors.canvas)
    }
    Box(modifier.fillMaxWidth()) {
        BiliLazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .testTag("reader_chat_messages"),
            contentPadding = PaddingValues(
                horizontal = BiliScriptTheme.pageGutter,
                vertical = BiliScriptSpacing.item
            ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group),
            content = content
        )

        if (!highContrast && topFadeAlpha > 0.001f) {
            Spacer(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .height(BiliScriptSpacing.section + BiliScriptSpacing.detail)
                    .drawBehind { drawRect(brush = topFadeBrush, alpha = topFadeAlpha) }
                    .testTag("chat_messages_top_fade")
            )
        }
        if (!highContrast && bottomFadeAlpha > 0.001f) {
            Spacer(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(BiliScriptSpacing.section)
                    .drawBehind { drawRect(brush = bottomFadeBrush, alpha = bottomFadeAlpha) }
                    .testTag("chat_messages_bottom_fade")
            )
        }

        androidx.compose.animation.AnimatedVisibility(
            visible = follow.showJump && hasMessages,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
        ) {
            Surface(
                onClick = { follow.jumpToBottom() },
                shape = CircleShape,
                color = colors.card,
                border = biliSurfaceBorder(colors = colors),
                tonalElevation = 0.dp,
                shadowElevation = 0.dp,
                modifier = Modifier
                    .size(BiliScriptTouchMin)
                    .biliSurfaceShadow(cornerRadius = 22.dp, elevated = true)
                    .testTag("chat_scroll_to_bottom")
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = ReaderIcons.keyboardArrowDown,
                        contentDescription = if (follow.hasNewContent) "有新内容，回到底部" else "回到底部",
                        tint = if (follow.hasNewContent) colors.accent else colors.textSecondary,
                        modifier = Modifier.size(22.dp)
                    )
                    if (follow.hasNewContent) {
                        Box(Modifier.align(Alignment.TopEnd).padding(5.dp).size(7.dp).background(colors.accent, CircleShape))
                    }
                }
            }
        }
    }
}

@Composable
internal fun ChatError(bannerError: String?) {
    val colors = BiliScriptTheme.colors
    if (!bannerError.isNullOrBlank()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail)
                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                .background(colors.dangerSoft)
                .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                .testTag("chat_error_banner")
        ) {
            Text(
                text = bannerError,
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        }
    }
}

@Composable
internal fun AiSetupPrompt(
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    message: String? = null,
    actionModifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Text(
                text = message ?: "还没有配置 AI 平台",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary,
                textAlign = TextAlign.Center
            )
            TextButton(
                onClick = onOpenSettings,
                modifier = actionModifier.heightIn(min = BiliScriptTouchMin),
                shape = CircleShape,
                colors = ButtonDefaults.textButtonColors(
                    containerColor = colors.accentSoft,
                    contentColor = colors.tintedAccentText
                ),
                contentPadding = PaddingValues(horizontal = BiliScriptSpacing.group)
            ) {
                Text("前往设置", style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}
