package com.biliscript.android.ui.reader

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lightbulb
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.biliscript.android.ReaderHost
import com.biliscript.android.ui.chat.speechTextFromMarkdown
import com.biliscript.android.ui.chat.rememberChatSpeech
import com.biliscript.android.ui.settings.SettingsSection
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewChapter
import com.biliscript.android.ui.navigation.formatTimestampSeconds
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

private const val SUMMARY_LINES = 3
private const val CHAPTER_LINES = 2
private const val GENERATING_OVERVIEW = "正在生成概览…"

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
    speechHost: ReaderHost? = null,
    videoDurationSec: Double = 0.0,
    sourceChapters: List<OverviewChapter> = emptyList(),
    waitingForChat: Boolean = false,
    activeSubtitleTask: ActiveTaskItem? = null,
    chainingAsrForOverview: Boolean = false,
    subtitleProgress: String = "",
    subtitleFraction: Double? = null,
    costGuardMessage: String? = null,
    aiProviderConfigured: Boolean = true,
    hasSubtitles: Boolean = true,
    asrEligible: Boolean = false,
    asrSetup: AsrSetup? = null,
    onOpenAsrSettings: (SettingsSection) -> Unit = {},
    summaryIncludeComments: Boolean = false,
    summaryIncludeDanmaku: Boolean = false,
    onForceRefresh: () -> Unit = onGenerateOverview,
    onDeepGenerate: () -> Unit = {},
    onConfirmCostGuard: () -> Unit = {},
    onDismissCostGuard: () -> Unit = {},
    onCancelAsrChain: () -> Unit = {},
    onOpenAiSettings: () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors

    if (!costGuardMessage.isNullOrBlank()) {
        BiliConfirmDialog(
            title = "长视频费用确认",
            message = costGuardMessage,
            confirmLabel = "确认本次生成",
            onConfirm = onConfirmCostGuard,
            onDismiss = onDismissCostGuard
        )
    }

    val speech = rememberChatSpeech(overview ?: sourceChapters, host = speechHost)
    val isChainingAsr = chainingAsrForOverview && activeSubtitleTask != null
    val isBusy = activeOverviewTask != null || isChainingAsr
    val loading = isBusy && overview == null
    val preview = if (loading) overviewStream?.collectAsState()?.value ?: activeOverviewTask else null
    val cancel = {
        if (isChainingAsr) onCancelAsrChain()
        else if (activeOverviewTask != null) onCancelTask(activeOverviewTask.requestId)
    }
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
            modifier = Modifier.fillMaxWidth().then(resize).heightIn(min = if (loading) summaryHeight else 0.dp),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) summary@{
            if (waitingForChat && overview == null) return@summary
            if (loading) {
                OverviewProgress(preview, isChainingAsr, subtitleProgress, subtitleFraction, cancel)
                return@summary
            }

            if (overview == null && !hasSubtitles && asrEligible && asrSetup != null && activeSubtitleTask == null) {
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
                            ?: "添加 AI 服务后就能生成概览和提问。",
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
                    summaryIncludeComments && summaryIncludeDanmaku -> "概览将参考字幕、热门评论和弹幕。"
                    summaryIncludeComments -> "概览将参考字幕和热门评论。"
                    summaryIncludeDanmaku -> "概览将参考字幕和弹幕。"
                    else -> null
                }
                if (description != null && errorMessage.isNullOrBlank()) {
                    Text(description, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                }
                if (canGenerate) {
                    BiliPrimaryButton(
                        text = when {
                            !hasSubtitles -> "转写并生成概览"
                            !errorMessage.isNullOrBlank() -> "重试"
                            else -> "生成概览"
                        },
                        onClick = onGenerateOverview,
                        modifier = Modifier.testTag("reader_overview_generate")
                    )
                }
                return@summary
            }

            if (overview.summary.isNotBlank()) {
                OverviewIntro(overview.summary, overview.hasConclusion, streaming = false)
            }
        }

        val partial = preview?.partialChapters.orEmpty()
        val chapters = overview?.chapters?.takeIf { it.isNotEmpty() } ?: remember(sourceChapters, partial) {
            if (partial.isEmpty()) sourceChapters
            else if (sourceChapters.isEmpty()) partial.distinctBy { it.timeSec }.sortedBy { it.timeSec }
            else {
                val byTime = partial.associateBy { it.timeSec.toLong() }
                sourceChapters.map { original ->
                    byTime[original.timeSec.toLong()]?.let { original.copy(summary = it.summary) } ?: original
                }
            }
        }
        if (chapters.isNotEmpty()) {
            Column(
                modifier = Modifier.fillMaxWidth().testTag("reader_overview_chapters_section"),
                verticalArrangement = Arrangement.spacedBy(
                    if (isBusy || overview != null) BiliScriptSpacing.group else BiliScriptSpacing.detail
                )
            ) {
                chapters.forEachIndexed { index, chapter ->
                    Column(
                        modifier = Modifier.fillMaxWidth().then(resize).testTag("reader_overview_chapter_$index"),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            OverviewTime(
                                chapter.timeSec, onJumpToBilibili,
                                modifier = Modifier.testTag("reader_overview_chapter_jump_$index")
                            )
                            Text(
                                text = chapter.title,
                                style = BiliScriptTheme.typography.strongTitle,
                                color = colors.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            if (!isBusy) SpeechButton(speech, "chapter_$index", "朗读本章") {
                                speechTextFromMarkdown(chapter.title + "\n" + chapter.summary)
                            }
                        }
                        if (chapter.summary.isNotBlank()) {
                            OverviewText(
                                chapter.summary,
                                "chapter_$index",
                                style = chapterStyle,
                                chapterMarkdown = true,
                                maxTimestampSeconds = videoDurationSec,
                                onJumpToSeconds = onJumpToBilibili
                            )
                        } else if (loading) {
                            Column(Modifier.fillMaxWidth()) { OverviewPlaceholder(chapterStyle, CHAPTER_LINES) }
                        }
                    }
                }
            }
        }
        if (overview == null) return@Column
        if (overview.communitySupplement.isNotEmpty()) {
            BiliSectionHeader(
                title = "社区补充",
                modifier = Modifier.testTag("reader_overview_community_section")
            )
            overview.communitySupplement.forEachIndexed { index, entry ->
                OverviewText(entry, "community_$index", style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
            }
        }
        if (overview.summary.isBlank() && chapters.isEmpty()) {
            Text(
                text = "未获取到视频概览。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        }
        if (isBusy) {
            if (isChainingAsr) {
                Column(
                    Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    AsrProgressBar(
                        fraction = subtitleFraction,
                        modifier = Modifier.fillMaxWidth().testTag("overview_asr_progress_bar")
                    )
                    Row(Modifier.align(Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            subtitleProgress.ifBlank { "正在转写视频…" },
                            color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium
                        )
                        OverviewStop(true, cancel)
                    }
                }
            } else {
                Row(Modifier.align(Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "正在重新生成概览…",
                        color = colors.textSecondary, style = MaterialTheme.typography.bodyMedium
                    )
                    OverviewStop(false, cancel)
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                SpeechButton(speech, "overview", "朗读概览全文") {
                    speechTextFromMarkdown(buildList {
                        add(overview.summary)
                        overview.chapters.ifEmpty { sourceChapters }.forEach {
                            add(it.title)
                            add(it.summary)
                        }
                        addAll(overview.communitySupplement)
                    }.joinToString("\n"))
                }
                if (canGenerate && !missingAiConfig) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        OverviewTextAction(
                            text = "深入总结一次",
                            icon = Icons.Outlined.Lightbulb,
                            onClick = onDeepGenerate,
                            modifier = Modifier.testTag("reader_overview_deep_generate")
                        )
                        OverviewTextAction(
                            text = if (hasSubtitles) "重新生成概览" else "转写并重新生成概览",
                            icon = Icons.Outlined.Refresh,
                            onClick = onForceRefresh,
                            modifier = Modifier.testTag("reader_overview_refresh")
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun OverviewTextAction(
    text: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.related)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = colors.textSecondary,
            modifier = Modifier.size(18.dp)
        )
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            color = colors.textSecondary
        )
    }
}

@Composable
private fun OverviewProgress(
    preview: ActiveTaskItem?,
    isChainingAsr: Boolean,
    subtitleProgress: String,
    subtitleFraction: Double?,
    onCancel: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val text = preview?.partialText.orEmpty()
    val style = MaterialTheme.typography.bodyLarge
    Column(Modifier.fillMaxWidth().testTag("reader_overview_progress")) {
        if (isChainingAsr) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Text(
                    text = subtitleProgress.ifBlank { "正在转写视频…" },
                    style = tabularNumberStyle(MaterialTheme.typography.bodyMedium),
                    color = colors.textSecondary,
                    modifier = Modifier.weight(1f)
                )
                OverviewStop(true, onCancel)
            }
            Spacer(Modifier.height(BiliScriptSpacing.detail))
            AsrProgressBar(
                fraction = subtitleFraction,
                modifier = Modifier.fillMaxWidth().testTag("overview_asr_progress_bar")
            )
            OverviewPlaceholder(style, SUMMARY_LINES - 1)
            return@Column
        }
        if (text.isNotBlank()) {
            OverviewIntro(
                text,
                preview?.hasConclusion == true,
                streaming = true,
                action = { OverviewStop(false, onCancel) }
            )
            return@Column
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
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
                            subtitleProgress.ifBlank { "正在转写视频…" }
                        } else {
                            preview?.progress.orEmpty().ifBlank { GENERATING_OVERVIEW }
                        },
                        style = tabularNumberStyle(MaterialTheme.typography.bodyMedium),
                        color = colors.textSecondary
                    )
                }
                OverviewPlaceholder(style, SUMMARY_LINES - 1)
            }
            OverviewStop(isChainingAsr, onCancel)
        }
    }
}

@Composable
internal fun OverviewStop(isChainingAsr: Boolean, onCancel: () -> Unit) {
    BiliTouchIconButton(
        contentDescription = if (isChainingAsr) "停止转写并取消概览" else "停止生成概览",
        tint = BiliScriptTheme.colors.textSecondary,
        onClick = onCancel,
        modifier = Modifier.testTag("reader_overview_cancel")
    ) {
        Icon(Icons.Outlined.StopCircle, contentDescription = null, modifier = Modifier.size(26.dp))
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
