package com.biliscript.android.ui.widgets

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.tabularMonospaceStyle
import com.biliscript.android.ui.theme.tabularNumberStyle

internal const val TAG_WIDGET_CLIPS_CARD = "widget_clips_card"
internal const val TAG_WIDGET_CLIP_ITEM_PREFIX = "widget_clip_item_"

@Composable
internal fun ClipsWidgetCard(
    rawSource: String,
    closed: Boolean,
    modifier: Modifier = Modifier,
    onJumpToTime: (Double) -> Unit = {}
) {
    val result = remember(rawSource, closed) {
        parseNativeWidgetBlock(NativeWidgetKind.CLIPS, rawSource, closed)
    }
    when (result) {
        is NativeWidgetParseResult.Streaming -> {
            NativeWidgetStreamingSkeleton(
                kind = NativeWidgetKind.CLIPS,
                rawText = result.rawText,
                modifier = modifier
            )
        }
        is NativeWidgetParseResult.Invalid -> {
            NativeWidgetFallbackCard(
                kind = NativeWidgetKind.CLIPS,
                lines = result.fallbackLines,
                rawText = result.rawText,
                modifier = modifier
            )
        }
        is NativeWidgetParseResult.Ready -> {
            val payload = result.payload as? NativeWidgetPayload.Clips
            if (payload != null) {
                ClipsWidgetCard(
                    data = payload.data,
                    modifier = modifier,
                    onJumpToTime = onJumpToTime
                )
            }
        }
    }
}

@Composable
internal fun ClipsWidgetCard(
    data: NativeClipsData,
    modifier: Modifier = Modifier,
    onJumpToTime: (Double) -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current

    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_CLIPS_CARD),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(BiliScriptSpacing.item),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = data.title?.takeIf { it.isNotBlank() } ?: NativeWidgetKind.CLIPS.displayLabel(),
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    text = "${data.clips.size} 段",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint,
                    maxLines = 1
                )
            }

            val highlight = data.highlight?.takeIf { it.isNotBlank() }
            if (highlight != null) {
                val barColor = colors.accent
                val highlightAnnotated = remember(highlight, colors.textPrimary, colors.accent) {
                    parseInlineMathToAnnotatedString(highlight, colors.textPrimary, colors.accent)
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.item)
                        .padding(bottom = BiliScriptSpacing.related)
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(colors.surface2)
                        .drawBehind {
                            drawRect(
                                color = barColor,
                                topLeft = Offset.Zero,
                                size = Size(3.dp.toPx(), size.height)
                            )
                        }
                        .padding(
                            start = BiliScriptSpacing.item,
                            end = BiliScriptSpacing.item,
                            top = BiliScriptSpacing.related,
                            bottom = BiliScriptSpacing.related
                        )
                ) {
                    Text(
                        text = highlightAnnotated,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textPrimary
                    )
                }
            }

            data.clips.forEachIndexed { index, clip ->
                HorizontalDivider(thickness = 1.dp, color = colors.border)
                val rangeLabel = remember(clip.from, clip.to) {
                    "[${formatClipRangeLabel(clip.from, clip.to)}]"
                }
                val summaryAnnotated = remember(clip.summary, colors.textSecondary, colors.accent) {
                    if (clip.summary.isNotBlank()) {
                        parseInlineMathToAnnotatedString(clip.summary, colors.textSecondary, colors.accent)
                    } else {
                        null
                    }
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = BiliScriptTouchMin)
                        .clickable(
                            role = Role.Button,
                            onClickLabel = "跳转到 ${clip.title}",
                            onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                onJumpToTime(clip.from)
                            }
                        )
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                        .testTag("$TAG_WIDGET_CLIP_ITEM_PREFIX$index"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = clip.title,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                            color = colors.textPrimary,
                            modifier = Modifier.weight(1f)
                        )
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                .background(colors.accentSoft)
                                .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
                        ) {
                            Text(
                                text = rangeLabel,
                                style = tabularMonospaceStyle(MaterialTheme.typography.labelSmall).copy(
                                    fontWeight = FontWeight.Medium
                                ),
                                color = colors.timeAccent,
                                maxLines = 1
                            )
                        }
                    }
                    if (summaryAnnotated != null) {
                        Text(
                            text = summaryAnnotated,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary
                        )
                    }
                }
            }
        }
    }
}
