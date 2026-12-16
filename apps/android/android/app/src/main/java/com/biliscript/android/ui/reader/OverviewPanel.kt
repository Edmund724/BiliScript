package com.biliscript.android.ui.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.rounded.BookmarkAdd
import androidx.compose.material.icons.rounded.BookmarkAdded
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.richmedia.splitRichMediaSegments
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.editorialQuoteStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlin.math.abs
import kotlin.math.roundToInt

private const val SILICONFLOW_TRANSLATE_PROVIDER_ID = "siliconflow-translate"

internal fun isAiProviderConfigured(
    providers: List<ProviderItem>,
    settings: MobileSettings
): Boolean {
    val selectedId = settings.defaultModel.trim()
    if (selectedId.isEmpty()) return false
    val provider = providers.firstOrNull { item ->
        item.enabled &&
            item.id == selectedId &&
            item.id != SILICONFLOW_TRANSLATE_PROVIDER_ID
    } ?: return false
    if (provider.requiresKey && !provider.hasSavedKey) return false
    val resolvedModel = settings.defaultAiModel.trim().ifBlank {
        provider.model?.trim().orEmpty().ifBlank {
            provider.models.firstOrNull()?.trim().orEmpty()
        }
    }
    return resolvedModel.isNotEmpty()
}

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

internal fun isOverviewQuoteSaved(
    highlights: List<HighlightItem>,
    quote: OverviewQuote
): Boolean {
    val trimmed = quote.content.trim()
    if (trimmed.isEmpty()) return false
    return highlights.any { item ->
        item.source == "overview" &&
            item.text.trim() == trimmed &&
            ((item.from == null && quote.timeSec == null) ||
                (item.from != null && quote.timeSec != null && abs(item.from - quote.timeSec) < 0.5))
    }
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
    activeAsrTask: ActiveTaskItem? = null,
    chainingAsrForOverview: Boolean = false,
    asrProgress: String = "",
    costGuardMessage: String? = null,
    aiProviderConfigured: Boolean = true,
    hasSubtitles: Boolean = true,
    asrEligible: Boolean = false,
    overviewAiSummary: Boolean = true,
    overviewAiChapters: Boolean = true,
    overviewAiQuotes: Boolean = true,
    summaryIncludeComments: Boolean = false,
    summaryIncludeDanmaku: Boolean = false,
    highlights: List<HighlightItem> = emptyList(),
    onForceRefresh: () -> Unit = onGenerateOverview,
    onConfirmCostGuard: () -> Unit = {},
    onDismissCostGuard: () -> Unit = {},
    onCancelAsrChain: () -> Unit = {},
    onSaveQuoteToNotes: (OverviewQuote) -> Boolean = { false },
    onOpenAiSettings: () -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette
    val fontSizeScale = (BiliScriptTheme.fontScale * 100f).roundToInt()
    val haptic = LocalHapticFeedback.current

    var actionFeedback by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(actionFeedback) {
        if (!actionFeedback.isNullOrBlank()) {
            delay(2200L)
            actionFeedback = null
        }
    }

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
    val anySubmoduleEnabled = overviewAiSummary || overviewAiChapters || overviewAiQuotes
    val preview = overviewStream?.collectAsState()?.value ?: activeOverviewTask
    val effectiveStreamingText = preview?.partialText.orEmpty()
    val streamingSegments = remember(effectiveStreamingText, activeOverviewTask != null) {
        if (activeOverviewTask != null && effectiveStreamingText.isNotBlank()) {
            splitRichMediaSegments(effectiveStreamingText, isStreaming = true)
        } else {
            emptyList()
        }
    }

    val summarySegments = remember(overview?.summary, overviewAiSummary) {
        if (overviewAiSummary && !overview?.summary.isNullOrBlank()) {
            splitRichMediaSegments(overview!!.summary, isStreaming = false)
        } else {
            emptyList()
        }
    }

    val visibleChapters = if (overviewAiChapters) overview?.chapters.orEmpty() else emptyList()
    val visibleQuotes = if (overviewAiQuotes) overview?.quotes.orEmpty() else emptyList()
    val visibleCommunity = overview?.communitySupplement.orEmpty()
    val hasSummary = summarySegments.isNotEmpty()
    val hasIntro = hasSummary || visibleChapters.isNotEmpty()
    val hasVideoSections = hasIntro || visibleQuotes.isNotEmpty()
    val hasVisibleOverviewContent = hasVideoSections || visibleCommunity.isNotEmpty()
    val sectionHeader = Modifier.padding(top = BiliScriptSpacing.section - BiliScriptSpacing.item)
    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_overview_panel"),
        contentPadding = PaddingValues(BiliScriptTheme.pageGutter),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        if (!actionFeedback.isNullOrBlank()) {
            item(key = "overview_feedback") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.accentSoft)
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                        .testTag("reader_overview_feedback")
                ) {
                    BiliStatusDot(
                        label = actionFeedback.orEmpty(),
                        tone = BiliStatusTone.ACCENT
                    )
                }
            }
        }

        if (isBusy) {
            item(key = "overview_active_task") {
                val statusLabel = when {
                    isChainingAsr -> asrProgress.ifBlank { "无公开字幕，正在语音转写后生成概览..." }
                    !preview?.progress.isNullOrBlank() -> preview!!.progress
                    !activeOverviewTask?.progress.isNullOrBlank() -> activeOverviewTask!!.progress
                    else -> "正在生成章节概览..."
                }
                BiliSurfaceCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("reader_overview_progress")
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        BiliStatusDot(
                            label = statusLabel,
                            tone = BiliStatusTone.ACCENT,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
                        BiliDangerButton(
                            text = "停止",
                            onClick = {
                                if (isChainingAsr) {
                                    onCancelAsrChain()
                                } else {
                                    activeOverviewTask?.let { onCancelTask(it.requestId) }
                                }
                            },
                            modifier = Modifier.testTag("reader_overview_cancel")
                        )
                    }
                }
            }

            if (streamingSegments.isNotEmpty()) {
                itemsIndexed(
                    items = streamingSegments,
                    key = { index, _ -> "overview_stream_seg_$index" }
                ) { index, segment ->
                    when (segment) {
                        is RichMediaSegment.Text -> {
                            BiliSurfaceCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_overview_stream_text_$index")
                            ) {
                                RichMediaInlineTextBlock(
                                    text = segment.content,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textSecondary
                                )
                            }
                        }
                        is RichMediaSegment.Block -> {
                            RichMediaBlockCard(
                                spec = segment.spec,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_overview_stream_block_$index")
                            )
                        }
                    }
                }
            }
        }

        if (missingAiConfig) {
            item(key = "overview_missing_ai_config") {
                BiliSurfaceCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("reader_overview_missing_ai_config")
                ) {
                    BiliStatusDot(
                        label = "未完成 AI 平台配置",
                        tone = BiliStatusTone.WARN
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Text(
                        text = errorMessage?.takeIf { isAiConfigMissingError(it) }
                            ?: "请在设置中启用 AI 平台并填写密钥与默认模型，即可生成章节概览与金句。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                    BiliPrimaryButton(
                        text = "前往配置 AI 平台",
                        onClick = onOpenAiSettings,
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.Settings,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        modifier = Modifier.testTag("reader_overview_open_ai_settings")
                    )
                }
            }
        } else if (!errorMessage.isNullOrBlank()) {
            item(key = "overview_error") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .padding(BiliScriptSpacing.item)
                        .testTag("reader_overview_error")
                ) {
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }
            }
        }

        if (!anySubmoduleEnabled) {
            item(key = "overview_submodules_disabled") {
                BiliSurfaceCard(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("reader_overview_submodules_disabled")
                ) {
                    Text(
                        text = "已关闭所有概览子模块",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                    Text(
                        text = "摘要、章节目录与关键金句均已关闭，请在设置中至少开启一项。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                    BiliSecondaryButton(
                        text = "前往调整概览设置",
                        onClick = onOpenAiSettings,
                        modifier = Modifier.testTag("reader_overview_open_ai_settings")
                    )
                }
            }
        } else if (overview == null) {
            if (!isBusy && !missingAiConfig) {
                item(key = "overview_empty") {
                    val canStart = hasSubtitles || asrEligible
                    val description = when {
                        !hasSubtitles && asrEligible ->
                            "当前视频无公开字幕，点击后将先执行语音转写，再自动生成章节概览。"
                        !hasSubtitles ->
                            "当前视频暂无可用字幕，暂无法生成章节概览。"
                        summaryIncludeComments && summaryIncludeDanmaku ->
                            "将结合字幕、热门评论与弹幕脉络提炼核心摘要、分章目录与关键金句。"
                        summaryIncludeComments ->
                            "将结合字幕与热门评论提炼核心摘要、分章目录与关键金句。"
                        summaryIncludeDanmaku ->
                            "将结合字幕与弹幕脉络提炼核心摘要、分章目录与关键金句。"
                        else ->
                            "基于当前视频字幕提炼核心摘要、分章目录与关键金句。"
                    }
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = "暂无章节概览",
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.textPrimary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                        Text(
                            text = description,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                        BiliPrimaryButton(
                            text = if (!hasSubtitles && asrEligible) "转写并生成概览" else "生成章节概览",
                            onClick = onGenerateOverview,
                            enabled = canStart,
                            modifier = Modifier.testTag("reader_overview_generate")
                        )
                    }
                }
            }
        } else {
            if (hasSummary) {
                item(key = "overview_summary_header") {
                    BiliSectionHeader(
                        title = "内容摘要",
                        modifier = Modifier.testTag("reader_overview_summary_section")
                    )
                }
                itemsIndexed(
                    items = summarySegments,
                    key = { index, _ -> "overview_summary_seg_$index" }
                ) { index, segment ->
                    when (segment) {
                        is RichMediaSegment.Text -> {
                            BiliSurfaceCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_overview_summary_text_$index")
                            ) {
                                RichMediaInlineTextBlock(
                                    text = segment.content,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = colors.textPrimary
                                )
                            }
                        }
                        is RichMediaSegment.Block -> {
                            RichMediaBlockCard(
                                spec = segment.spec,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("reader_overview_summary_block_$index")
                            )
                        }
                    }
                }
            }

            if (visibleChapters.isNotEmpty()) {
                item(key = "overview_chapters_header") {
                    BiliSectionHeader(
                        title = "章节目录",
                        modifier = (if (hasSummary) sectionHeader else Modifier)
                            .testTag("reader_overview_chapters_section"),
                        trailing = {
                            Text(
                                text = "${visibleChapters.size}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                    )
                }
                item(key = "overview_chapters_card") {
                    BiliSurfaceCard(
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(0.dp)
                    ) {
                        visibleChapters.forEachIndexed { index, chapter ->
                            val chapterSegments = remember(chapter.summary) {
                                if (chapter.summary.isNotBlank()) {
                                    splitRichMediaSegments(chapter.summary, isStreaming = false)
                                } else {
                                    emptyList()
                                }
                            }
                            val chapterTexts = chapterSegments.filterIsInstance<RichMediaSegment.Text>()
                            val chapterBlocks = chapterSegments.filterIsInstance<RichMediaSegment.Block>()

                            if (index > 0) {
                                HorizontalDivider(
                                    color = colors.divider,
                                    thickness = 0.5.dp,
                                    modifier = Modifier.padding(horizontal = BiliScriptSpacing.group)
                                )
                            }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
                                    .testTag("reader_overview_chapter_$index")
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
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
                                        text = chapter.title,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = colors.textPrimary,
                                        modifier = Modifier.weight(1f)
                                    )
                                }
                                if (chapterTexts.isNotEmpty()) {
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                                    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                                        chapterTexts.forEach { textSeg ->
                                            RichMediaInlineTextBlock(
                                                text = textSeg.content,
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = colors.textSecondary
                                            )
                                        }
                                    }
                                }
                                chapterBlocks.forEach { blockSeg ->
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                    RichMediaBlockCard(
                                        spec = blockSeg.spec,
                                        modifier = Modifier.fillMaxWidth()
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (visibleQuotes.isNotEmpty()) {
                item(key = "overview_quotes_header") {
                    BiliSectionHeader(
                        title = "关键金句",
                        modifier = (if (hasIntro) sectionHeader else Modifier)
                            .testTag("reader_overview_quotes_section"),
                        trailing = {
                            Text(
                                text = "${visibleQuotes.size}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                    )
                }
                itemsIndexed(
                    items = visibleQuotes,
                    key = { index, quote -> "quote_${index}_${quote.content.hashCode()}" }
                ) { index, quote ->
                    val saved = isOverviewQuoteSaved(highlights, quote)
                    val quoteSegments = remember(quote.content) {
                        splitRichMediaSegments(quote.content, isStreaming = false)
                    }
                    val quoteTexts = quoteSegments.filterIsInstance<RichMediaSegment.Text>()
                    val quoteBlocks = quoteSegments.filterIsInstance<RichMediaSegment.Block>()

                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliSurfaceCard(
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("reader_overview_quote_$index"),
                            contentPadding = PaddingValues(BiliScriptSpacing.item)
                        ) {
                            if (quoteTexts.isNotEmpty()) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(IntrinsicSize.Min),
                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .width(3.dp)
                                            .fillMaxHeight()
                                            .clip(RoundedCornerShape(BiliScriptRadius.xs))
                                            .background(colors.accent)
                                    )
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                                    ) {
                                        quoteTexts.forEach { textSeg ->
                                            RichMediaInlineTextBlock(
                                                text = textSeg.content,
                                                style = editorialQuoteStyle(palette, fontSizeScale),
                                                color = colors.textPrimary
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                if (quote.timeSec != null) {
                                    OverviewTimestampPill(
                                        seconds = quote.timeSec,
                                        onClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            onJumpToBilibili(quote.timeSec)
                                        },
                                        modifier = Modifier.testTag("reader_overview_quote_jump_$index")
                                    )
                                } else {
                                    Spacer(modifier = Modifier.weight(1f))
                                }
                                QuoteSaveToNotesChip(
                                    saved = saved,
                                    onClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                        val added = onSaveQuoteToNotes(quote)
                                        actionFeedback = if (added) "已存入笔记摘录" else "该金句已在笔记中"
                                    },
                                    modifier = Modifier.testTag("reader_overview_quote_save_$index")
                                )
                            }
                        }
                        quoteBlocks.forEach { blockSeg ->
                            RichMediaBlockCard(
                                spec = blockSeg.spec,
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }
            }

            if (visibleCommunity.isNotEmpty()) {
                item(key = "overview_community_header") {
                    BiliSectionHeader(
                        title = "社区补充",
                        modifier = (if (hasVideoSections) sectionHeader else Modifier)
                            .testTag("reader_overview_community_section"),
                        trailing = {
                            Text(
                                text = "${visibleCommunity.size}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                    )
                }
                item(key = "overview_community") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        visibleCommunity.forEachIndexed { index, entry ->
                            if (index > 0) {
                                HorizontalDivider(
                                    color = colors.border,
                                    modifier = Modifier.padding(vertical = BiliScriptSpacing.related)
                                )
                            }
                            RichMediaInlineTextBlock(
                                text = entry,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }

            if (!hasVisibleOverviewContent && !isBusy) {
                item(key = "overview_filtered_empty") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = "当前已开启的概览模块暂无结果，可重新生成。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            }

            item(key = "overview_regenerate") {
                Box(
                    modifier = Modifier.fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    val canRefresh = !missingAiConfig && (hasSubtitles || asrEligible) && !isBusy
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(CircleShape)
                            .clickable(enabled = canRefresh, role = Role.Button, onClick = onForceRefresh)
                            .padding(horizontal = BiliScriptSpacing.group)
                            .testTag("reader_overview_refresh")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Refresh,
                            contentDescription = null,
                            tint = if (canRefresh) colors.textSecondary else colors.textFaint,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = "重新生成概览",
                            style = MaterialTheme.typography.labelLarge,
                            color = if (canRefresh) colors.textSecondary else colors.textFaint
                        )
                    }
                }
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
                style = tabularNumberStyle(MaterialTheme.typography.labelSmall).copy(
                    fontWeight = FontWeight.Medium
                ),
                color = colors.tintedAccentText,
                maxLines = 1
            )
        }
    }
}

@Composable
private fun QuoteSaveToNotesChip(
    saved: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val bgColor = if (saved) colors.accentSoft else colors.surface2
    val contentColor = if (saved) colors.tintedAccentText else colors.textSecondary
    val label = if (saved) "已存入笔记" else "存入笔记"

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label }
    ) {
        Row(
            modifier = Modifier
                .height(32.dp)
                .clip(CircleShape)
                .background(bgColor)
                .padding(horizontal = BiliScriptSpacing.item),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Icon(
                imageVector = if (saved) Icons.Rounded.BookmarkAdded else Icons.Rounded.BookmarkAdd,
                contentDescription = null,
                tint = contentColor,
                modifier = Modifier.size(16.dp)
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = contentColor,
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
