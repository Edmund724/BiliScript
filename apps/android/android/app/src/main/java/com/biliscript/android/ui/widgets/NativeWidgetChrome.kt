package com.biliscript.android.ui.widgets

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.tabularMonospaceStyle

internal const val TAG_WIDGET_STREAMING_SKELETON = "native_widget_streaming_skeleton"
internal const val TAG_WIDGET_FALLBACK_CARD = "native_widget_fallback_card"

@Composable
internal fun NativeWidgetStreamingSkeleton(
    kind: NativeWidgetKind,
    rawText: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_STREAMING_SKELETON),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = kind.displayLabel(),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                BiliStatusDot(
                    label = "生成中",
                    tone = BiliStatusTone.NEUTRAL
                )
            }
            Spacer(
                modifier = Modifier
                    .fillMaxWidth(0.55f)
                    .height(12.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.xs))
                    .background(colors.surface3)
            )
            Spacer(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(colors.surface2)
            )
            val preview = rawText.trim()
            if (preview.isNotEmpty()) {
                Text(
                    text = preview,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
internal fun NativeWidgetFallbackCard(
    kind: NativeWidgetKind,
    lines: List<String>,
    rawText: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_FALLBACK_CARD),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            BiliStatusDot(
                label = "${kind.displayLabel()}数据不完整，已显示原文",
                tone = BiliStatusTone.WARN
            )
            if (lines.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                    lines.forEach { line ->
                        Text(
                            text = line,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary
                        )
                    }
                }
            } else if (rawText.isNotBlank()) {
                Text(
                    text = rawText.trim(),
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textSecondary,
                    maxLines = 8,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
internal fun WidgetTimestampPill(
    seconds: Double,
    onJumpToTime: (Double) -> Unit,
    modifier: Modifier = Modifier,
    label: String = formatPlayerClock(seconds)
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val shape = RoundedCornerShape(BiliScriptRadius.sm)
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
            .clip(shape)
            .clickable(
                role = Role.Button,
                onClickLabel = "跳转到 $label",
                onClick = {
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onJumpToTime(seconds)
                }
            )
            .semantics {
                contentDescription = "跳转到 $label"
            }
            .padding(horizontal = BiliScriptSpacing.detail)
    ) {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(BiliScriptRadius.xs))
                .background(colors.accentSoft)
                .heightIn(min = 24.dp)
                .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                style = tabularMonospaceStyle(MaterialTheme.typography.labelSmall).copy(
                    fontWeight = FontWeight.Medium
                ),
                color = colors.timeAccent,
                maxLines = 1
            )
        }
    }
}
