package com.biliscript.android.ui.reader

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.biliscript.android.ui.settings.SettingsSection
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.richmedia.splitRichMediaSegments
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.flow.StateFlow

private const val SUMMARY_LINES = 2
private const val CHAPTER_LINES = 2
private val paragraphBreak = Regex("""\n(?:[ \t]*\n)+""")
private const val GENERATING_SUMMARY = "正在生成总结…"

internal fun isAiConfigMissingError(error: String?): Boolean {
    val msg = error?.trim().orEmpty()
    if (msg.isEmpty()) return false
    return msg.contains("请在设置中添加并启用 AI 平台") ||
        msg.contains("请在设置中填写 AI 平台密钥") ||
        msg.contains("请在设置中为 AI 平台选择模型") ||
        msg.contains("无法读取 AI 配置") ||
        msg.contains("未配置 AI") ||
        msg.contains("缺少 API Key", ignoreCase = true)
}

@Composable
internal fun OverviewPanel(
    overview: OverviewAnalysisModel?,
    activeOverviewTask: ActiveTaskItem?,
    overviewStream: StateFlow<ActiveTaskItem?>? = null,
    errorMessage: String?,
    onGenerateOverview: () -> Unit,
    onCancelTask: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    modifier: Modifier = Modifier,
    sourceChapters: List<OverviewChapter> = emptyList(),
    waitingForChat: Boolean = false,
    activeAsrTask: ActiveTaskItem? = null,
    chainingAsrForOverview: Boolean = false,
    asrProgress: String = "",
    costGuardMessage: String? = null,
    aiProviderConfigured: Boolean = true,
    hasSubtitles: Boolean = true,
    asrEligible: Boolean = false,
    asrSetup: AsrSetup? = null,
    onOpenAsrSettings: (SettingsSection) -> Unit = {},
    summaryIncludeComments: Boolean = false,
    summaryIncludeDanmaku: Boolean = false,
    onForceRefresh: () -> Unit = onGenerateOverview,
    onConfirmCostGuard: () -> Unit = {},
    onDismissCostGuard: () -> Unit = {},
    onCancelAsrChain: () -> Unit = {},
    onOpenAiSettings: () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current

    if (!costGuardMessage.isNullOrBlank()) {
        BiliConfirmDialog(
            title = "长视频费用确认",
            message = costGuardMessage,
            confirmLabel = "确认本次生成",
            onConfirm = onConfirmCostGuard,
            onDismiss = onDismissCostGuard
        )
    }

    val isChainingAsr = chainingAsrForOverview && activeAsrTask != null
    val isBusy = activeOverviewTask != null || isChainingAsr
    val missingAiConfig = !aiProviderConfigured || isAiConfigMissingError(errorMessage)
    val resize = if (rememberBiliReducedMotionEnabled()) Modifier else Modifier.animateContentSize(tween(200))
    val canGenerate = hasSubtitles || asrEligible
    val typography = MaterialTheme.typography
    val chapterStyle = typography.bodyMedium.copy(lineHeight = typography.bodyLarge.lineHeight)
    val summaryHeight = with(LocalDensity.current) { typography.bodyLarge.lineHeight.toDp() * SUMMARY_LINES }
    Column(
        modifier = modifier.fillMaxWidth().testTag("reader_overview_panel"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().then(resize).heightIn(min = if (isBusy) summaryHeight else 0.dp),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) summary@{
            if (waitingForChat && overview == null) return@summary
            if (isBusy) {
                OverviewProgress(
                    activeOverviewTask, overviewStream, isChainingAsr, asrProgress,
                    onCancel = {
                        if (isChainingAsr) onCancelAsrChain()
                        else activeOverviewTask?.let { onCancelTask(it.requestId) }
                    }
                )
                return@summary
            }

            if (overview == null && !hasSubtitles && asrEligible && asrSetup != null && activeAsrTask == null) {
                AsrSetupPrompt(asrSetup, onOpenAsrSettings)
                return@summary
            }

            if (missingAiConfig) {
                Column(
                    modifier = Modifier.fillMaxWidth().testTag("reader_overview_missing_ai_config"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    Text(
                        text = errorMessage?.takeIf { isAiConfigMissingError(it) }
                            ?: "添加 AI 服务后就能总结视频和提问。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                    BiliPrimaryButton(
                        text = "设置 AI 服务",
                        onClick = onOpenAiSettings,
                        modifier = Modifier.testTag("reader_overview_open_ai_settings")
                    )
                }
            } else if (!errorMessage.isNullOrBlank()) {
                Text(
                    text = errorMessage,
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.danger,
                    modifier = Modifier.testTag("reader_overview_error")
                )
            }

            if (overview == null) {
                if (missingAiConfig || !costGuardMessage.isNullOrBlank()) return@summary
                val description = when {
                    !hasSubtitles && asrEligible -> "没有可用字幕。转写会将音频发送给所选平台，可能产生费用。"
                    !hasSubtitles -> "暂时无法获取字幕，请在「字幕」页查看原因。"
                    summaryIncludeComments && summaryIncludeDanmaku -> "总结将参考字幕、热门评论和弹幕。"
                    summaryIncludeComments -> "总结将参考字幕和热门评论。"
                    summaryIncludeDanmaku -> "总结将参考字幕和弹幕。"
                    else -> null
                }
                if (description != null && errorMessage.isNullOrBlank()) {
                    Text(description, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                }
                if (canGenerate) {
                    BiliPrimaryButton(
                        text = when {
                            !hasSubtitles -> "转写并总结"
                            !errorMessage.isNullOrBlank() -> "重试"
                            else -> "生成总结"
                        },
                        onClick = onGenerateOverview,
                        modifier = Modifier.testTag("reader_overview_generate")
                    )
                }
                return@summary
            }

            if (overview.summary.isNotBlank()) {
                OverviewText(
                    overview.summary, "summary",
                    modifier = Modifier.fillMaxWidth().testTag("reader_overview_summary_section")
                )
            }
        }

        val chapters = overview?.chapters?.takeIf { it.isNotEmpty() } ?: sourceChapters
        if (chapters.isNotEmpty()) {
            Column(
                modifier = Modifier.fillMaxWidth().testTag("reader_overview_chapters_section"),
                verticalArrangement = Arrangement.spacedBy(
                    if (isBusy || overview != null) BiliScriptSpacing.group else BiliScriptSpacing.detail
                )
            ) {
                chapters.forEachIndexed { index, chapter ->
                    Column(
                        modifier = Modifier.fillMaxWidth().testTag("reader_overview_chapter_$index"),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            OverviewTimestampPill(
                                seconds = chapter.timeSec,
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onJumpToBilibili(chapter.timeSec)
                                },
                                modifier = Modifier.testTag("reader_overview_chapter_jump_$index")
                            )
                            Text(
                                text = "${index + 1}. ${chapter.title}",
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        if (isBusy || chapter.summary.isNotBlank()) {
                            Column(Modifier.fillMaxWidth().then(resize)) {
                                if (chapter.summary.isBlank()) {
                                    OverviewPlaceholder(chapterStyle, CHAPTER_LINES)
                                } else {
                                    OverviewText(chapter.summary, "chapter_$index", style = chapterStyle, color = colors.textSecondary)
                                }
                            }
                        }
                    }
                }
            }
        }
        if (isBusy || overview == null) return@Column
        if (overview.communitySupplement.isNotEmpty()) {
            BiliSectionHeader(
                title = "社区补充",
                modifier = Modifier.testTag("reader_overview_community_section")
            )
            overview.communitySupplement.forEach { entry ->
                RichMediaInlineTextBlock(entry, MaterialTheme.typography.bodyMedium, colors.textSecondary)
            }
        }
        if (overview.summary.isBlank() && chapters.isEmpty()) {
            Text(
                text = "未获取到视频总结。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        }
        if (canGenerate && !missingAiConfig) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                modifier = Modifier
                    .align(Alignment.End)
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(CircleShape)
                    .clickable(role = Role.Button, onClick = onForceRefresh)
                    .padding(horizontal = BiliScriptSpacing.related)
                    .testTag("reader_overview_refresh")
            ) {
                Icon(
                    imageVector = Icons.Outlined.Refresh,
                    contentDescription = null,
                    tint = colors.textSecondary,
                    modifier = Modifier.size(18.dp)
                )
                Text(
                    text = if (hasSubtitles) "重新生成总结" else "转写并重新总结",
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.textSecondary
                )
            }
        }
    }
}

@Composable
private fun OverviewProgress(
    activeOverviewTask: ActiveTaskItem?,
    overviewStream: StateFlow<ActiveTaskItem?>?,
    isChainingAsr: Boolean,
    asrProgress: String,
    onCancel: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val preview = overviewStream?.collectAsState()?.value ?: activeOverviewTask
    val text = preview?.partialText.orEmpty()
    val style = MaterialTheme.typography.bodyLarge
    Row(
        modifier = Modifier.fillMaxWidth().testTag("reader_overview_progress"),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Column(Modifier.weight(1f)) {
            if (text.isBlank()) {
                Row(
                    modifier = Modifier.heightIn(min = with(LocalDensity.current) { style.lineHeight.toDp() }),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        trackColor = colors.accentSoft,
                        color = colors.accent
                    )
                    Text(
                        text = if (isChainingAsr) {
                            asrProgress.ifBlank { "正在转写视频…" }
                        } else {
                            preview?.progress.orEmpty().ifBlank { GENERATING_SUMMARY }
                                .replaceFirst("正在生成概览…", GENERATING_SUMMARY)
                        },
                        style = tabularNumberStyle(MaterialTheme.typography.bodyMedium),
                        color = colors.textSecondary
                    )
                }
                OverviewPlaceholder(style, SUMMARY_LINES - 1)
            } else {
                OverviewText(text, "stream", streaming = true)
            }
        }
        BiliTouchIconButton(
            contentDescription = if (isChainingAsr) "停止转写并取消总结" else "停止生成总结",
            tint = colors.textSecondary,
            onClick = onCancel,
            modifier = Modifier.testTag("reader_overview_cancel")
        ) {
            Icon(Icons.Outlined.StopCircle, contentDescription = null, modifier = Modifier.size(26.dp))
        }
    }
}

@Composable
private fun OverviewPlaceholder(style: TextStyle, lines: Int) {
    val line = with(LocalDensity.current) { style.lineHeight.toDp() }
    val fill = BiliScriptTheme.colors.textPrimary.copy(alpha = 0.08f)
    repeat(lines) { index ->
        Box(Modifier.fillMaxWidth().height(line), contentAlignment = Alignment.CenterStart) {
            Box(
                Modifier.fillMaxWidth(if (index == lines - 1) 0.62f else 0.96f)
                    .height(line * 0.48f)
                    .background(fill, CircleShape)
            )
        }
    }
}

@Composable
private fun OverviewText(
    text: String,
    tag: String,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    style: TextStyle = MaterialTheme.typography.bodyLarge,
    color: Color = BiliScriptTheme.colors.textPrimary
) {
    val segments = remember(text, streaming) {
        splitRichMediaSegments(text, isStreaming = streaming).flatMap { segment ->
            when (segment) {
                is RichMediaSegment.Text -> segment.content.trim().split(paragraphBreak).map { RichMediaSegment.Text(it) }
                is RichMediaSegment.Block -> listOf(segment)
            }
        }
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        segments.forEachIndexed { index, segment ->
            when (segment) {
                is RichMediaSegment.Text -> RichMediaInlineTextBlock(
                    text = segment.content,
                    style = style,
                    color = color,
                    modifier = Modifier.testTag("reader_overview_${tag}_text_$index")
                )
                is RichMediaSegment.Block -> RichMediaBlockCard(
                    spec = segment.spec,
                    modifier = Modifier.fillMaxWidth().testTag("reader_overview_${tag}_block_$index")
                )
            }
        }
    }
}

@Composable
internal fun OverviewTimestampPill(
    seconds: Double,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val label = formatTimestampSeconds(seconds)
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "跳转到 B 站 $label" }
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .height(24.dp)
                .clip(CircleShape)
                .background(colors.accentSoft)
                .padding(horizontal = BiliScriptSpacing.related)
        ) {
            Text(
                text = label,
                style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
                color = colors.tintedAccentText,
                maxLines = 1
            )
        }
    }
}

@Composable
internal fun RichMediaInlineTextBlock(
    text: String,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val annotated = remember(text, color, colors.accent, style.fontSize) {
        parseInlineMathToAnnotatedString(
            text = text,
            baseColor = color,
            accentColor = colors.accent,
            codeFontSize = style.fontSize
        )
    }
    Text(
        text = annotated,
        style = style,
        color = color,
        modifier = modifier
    )
}
