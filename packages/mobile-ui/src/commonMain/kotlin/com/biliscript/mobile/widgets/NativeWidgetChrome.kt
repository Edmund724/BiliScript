package com.biliscript.mobile.widgets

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.tabularMonospaceStyle
import kotlinx.coroutines.CancellationException

internal const val TAG_WIDGET_STREAMING_SKELETON = "native_widget_streaming_skeleton"
internal const val TAG_WIDGET_FALLBACK_CARD = "native_widget_fallback_card"

@Composable
internal fun NativeWidgetCard(
    blockIndex: Int,
    kind: NativeWidgetKind,
    rawSource: String,
    closed: Boolean,
    videoTitle: String,
    diagramSeekLimit: Double?,
    onJumpToTime: (Double) -> Unit
) {
    if (!closed) {
        NativeWidgetStreamingSkeleton(kind)
        return
    }
    val host = LocalWidgetHost.current
    if (host == null) {
        NativeWidgetFallbackCard("已显示${kind.label}源码", emptyList(), rawSource)
        return
    }
    key(kind, rawSource) {
        var attempt by remember { mutableIntStateOf(0) }
        val parsed by produceState<Result<NativeWidgetResult>?>(null, host, attempt) {
            value = null
            value = try {
                Result.success(host.parse(kind, rawSource))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Result.failure(error)
            }
        }
        when (val result = parsed?.getOrNull()) {
            null -> if (parsed == null) {
                NativeWidgetStreamingSkeleton(kind)
            } else {
                NativeWidgetFallbackCard("无法加载${kind.label}，请重试", emptyList(), rawSource, onRetry = { attempt++ })
            }
            is NativeWidgetResult.Invalid -> NativeWidgetFallbackCard(
                "${kind.label}数据不完整，已显示可读内容", result.lines, rawSource
            )
            is NativeWidgetResult.Clips -> ClipsWidgetCard(result.data, onJumpToTime = onJumpToTime)
            is NativeWidgetResult.Quiz -> {
                val history = LocalQuizHistory.current
                key(history, blockIndex) {
                    val progress by produceState<QuizProgress?>(null) {
                        value = history?.load(blockIndex, result.data) ?: QuizProgress()
                    }
                    val saved = progress
                    if (saved == null) NativeWidgetStreamingSkeleton(kind)
                    else QuizWidgetCard(
                        data = result.data,
                        initial = saved,
                        onChange = { history?.save(blockIndex, result.data, it) },
                        onJumpToTime = onJumpToTime
                    )
                }
            }
            is NativeWidgetResult.Cards -> CardsWidgetCard(
                data = result.data,
                onJumpToTime = onJumpToTime,
                export = host.ankiActions(result.data, videoTitle)
            )
            is NativeWidgetResult.Chart -> ChartWidgetCard(result.data, diagramSeekLimit, onJumpToTime, host::formatChartValue)
            is NativeWidgetResult.Flow -> FlowWidgetCard(result.data, diagramSeekLimit, onJumpToTime)
            is NativeWidgetResult.Ui -> UiWidgetCard(result.data, diagramSeekLimit, onJumpToTime)
        }
    }
}

@Composable
private fun NativeWidgetStreamingSkeleton(kind: NativeWidgetKind) {
    val colors = BiliScriptTheme.colors
    val cardRadius = colors.cardRadius
    Surface(
        modifier = Modifier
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
                    text = kind.label,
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
        }
    }
}

@Composable
private fun NativeWidgetFallbackCard(
    status: String,
    lines: List<String>,
    rawText: String,
    onRetry: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val cardRadius = colors.cardRadius
    Surface(
        modifier = Modifier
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
                label = status,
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
            if (onRetry != null) BiliSecondaryButton(text = "重试", onClick = onRetry)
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
                    haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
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
                style = tabularMonospaceStyle(MaterialTheme.typography.labelSmall),
                color = colors.timeAccent,
                maxLines = 1
            )
        }
    }
}
