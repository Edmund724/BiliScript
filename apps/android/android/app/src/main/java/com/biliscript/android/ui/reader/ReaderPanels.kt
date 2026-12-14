package com.biliscript.android.ui.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.AsrPreviewSnapshot
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ChatQuoteAttachment
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.OverviewQuote
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatHistorySubpage
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import org.json.JSONObject

@Immutable
internal data class ChatMessageItem(
    val role: String,
    val content: String,
    val thinking: String = "",
    val stopped: Boolean = false
)

internal fun parseChatMessages(json: JSONObject?): List<ChatMessageItem> {
    val array = json?.optJSONArray("messages") ?: return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            val content = item.optString("content").trim()
            val thinking = item.optString("thinking").trim()
            if (content.isNotEmpty() || thinking.isNotEmpty()) {
                add(
                    ChatMessageItem(
                        role = item.optString("role", "assistant"),
                        content = content,
                        thinking = thinking,
                        stopped = item.optBoolean("stopped", false)
                    )
                )
            }
        }
    }
}

internal fun formatNoSubtitleReason(reason: String?): String = when (reason?.trim()) {
    "bili-login-required" -> "需登录 B 站账号后读取该视频字幕"
    "upower-exclusive" -> "该视频为充电专属内容，无法公开读取字幕"
    null, "", "no-subtitles", "empty" -> "当前视频暂无可用字幕"
    else -> "当前视频暂不可读取字幕"
}

internal fun isBiliLoginRequiredForSubtitles(clip: VideoClip): Boolean =
    clip.noSubtitleReason?.trim() == "bili-login-required" ||
        clip.subtitleFetchState == "bili-login-required"

@Immutable
internal data class SubtitlePanelInput(
    val clip: VideoClip,
    val cues: List<SubtitleCue>,
    val secondaryCues: List<SubtitleCue>,
    val secondaryLang: String? = null,
    val subtitleLoading: Boolean,
    val activeAsrTask: ActiveTaskItem?,
    val asrProgress: String,
    val asrFraction: Double? = null,
    val asrPreview: AsrPreviewSnapshot? = null,
    val asrError: String? = null,
    val asrEligible: Boolean = false,
    val asrAutoFallback: String = "on-demand",
    val activeTranslationTask: ActiveTaskItem? = null,
    val translationError: String? = null,
    val bilingualEnabled: Boolean = false,
    val bilingualDisplayOrder: String = "original-first",
    val targetLanguage: String = "zh",
    val segmentationStrategy: String = "auto",
    val fontSizeScale: Int = 100,
    val defaultExportFormat: String = "srt",
    val includeDateInFilename: Boolean = true,
    val highlights: List<HighlightItem> = emptyList(),
    val searchQuery: String,
    val onSearchQueryChange: (String) -> Unit,
    val onSelectTrack: (String) -> Unit,
    val onToggleBilingual: () -> Unit = {},
    val onSelectTargetLanguage: (String) -> Unit = {},
    val onSelectSegmentationStrategy: (String) -> Unit = {},
    val onStartAsr: () -> Unit = {},
    val onRetryAsr: () -> Unit = onStartAsr,
    val onCancelTask: (String) -> Unit,
    val onSaveHighlights: (List<HighlightItem>) -> Unit = {},
    val onQuoteToChat: (SubtitleQuoteDraft) -> Unit = {},
    val onJumpToBilibili: (Double) -> Unit,
    val onOpenAuthLogin: () -> Unit,
    val onRequestFullSheet: () -> Unit
)

@Immutable
internal data class OverviewPanelInput(
    val overview: OverviewAnalysisModel?,
    val activeOverviewTask: ActiveTaskItem?,
    val activeAsrTask: ActiveTaskItem? = null,
    val chainingAsrForOverview: Boolean = false,
    val asrProgress: String = "",
    val streamingOverviewText: String = "",
    val streamingProgress: String = "",
    val errorMessage: String? = null,
    val costGuardMessage: String? = null,
    val aiProviderConfigured: Boolean = true,
    val hasSubtitles: Boolean = true,
    val asrEligible: Boolean = false,
    val overviewAiSummary: Boolean = true,
    val overviewAiChapters: Boolean = true,
    val overviewAiQuotes: Boolean = true,
    val summaryIncludeComments: Boolean = false,
    val summaryIncludeDanmaku: Boolean = false,
    val highlights: List<HighlightItem> = emptyList(),
    val onGenerateOverview: () -> Unit,
    val onForceRefresh: () -> Unit = onGenerateOverview,
    val onConfirmCostGuard: () -> Unit = {},
    val onDismissCostGuard: () -> Unit = {},
    val onCancelTask: (String) -> Unit,
    val onCancelAsrChain: () -> Unit = {},
    val onJumpToBilibili: (Double) -> Unit,
    val onSaveQuoteToNotes: (OverviewQuote) -> Boolean = { false },
    val onOpenAiSettings: () -> Unit = {}
)

@Immutable
internal data class NotesPanelInput(
    val clip: VideoClip?,
    val overview: OverviewAnalysisModel? = null,
    val cues: List<SubtitleCue> = clip?.subtitleBody.orEmpty(),
    val secondaryCues: List<SubtitleCue> = emptyList(),
    val settings: MobileSettings = MobileSettings(),
    val noteDraft: String,
    val onNoteDraftChange: (String) -> Unit,
    val saving: Boolean,
    val savedNotice: String?,
    val highlights: List<HighlightItem>,
    val onSaveNow: () -> Unit,
    val onFlushDraft: (() -> Unit)? = null,
    val onDeleteHighlight: (String) -> Unit,
    val onJumpToBilibili: (Double) -> Unit,
    val onRequestFullSheet: () -> Unit
)

internal data class ReaderPanelSlots(
    val subtitles: @Composable (SubtitlePanelInput) -> Unit = { input ->
        SubtitlePanel(
            clip = input.clip,
            cues = input.cues,
            secondaryCues = input.secondaryCues,
            subtitleLoading = input.subtitleLoading,
            activeAsrTask = input.activeAsrTask,
            asrProgress = input.asrProgress,
            searchQuery = input.searchQuery,
            onSearchQueryChange = input.onSearchQueryChange,
            onSelectTrack = input.onSelectTrack,
            onCancelTask = input.onCancelTask,
            onJumpToBilibili = input.onJumpToBilibili,
            onOpenAuthLogin = input.onOpenAuthLogin,
            onRequestFullSheet = input.onRequestFullSheet,
            secondaryLang = input.secondaryLang,
            bilingualEnabled = input.bilingualEnabled,
            bilingualDisplayOrder = input.bilingualDisplayOrder,
            targetLanguage = input.targetLanguage,
            segmentationStrategy = input.segmentationStrategy,
            fontSizeScale = input.fontSizeScale,
            defaultExportFormat = input.defaultExportFormat,
            includeDateInFilename = input.includeDateInFilename,
            asrEligible = input.asrEligible,
            asrAutoFallback = input.asrAutoFallback,
            asrFraction = input.asrFraction,
            asrPreview = input.asrPreview,
            asrError = input.asrError,
            activeTranslationTask = input.activeTranslationTask,
            translationError = input.translationError,
            highlights = input.highlights,
            onToggleBilingual = input.onToggleBilingual,
            onSelectTargetLanguage = input.onSelectTargetLanguage,
            onSelectSegmentationStrategy = input.onSelectSegmentationStrategy,
            onStartAsr = input.onStartAsr,
            onRetryAsr = input.onRetryAsr,
            onSaveHighlights = input.onSaveHighlights,
            onQuoteToChat = input.onQuoteToChat
        )
    },
    val overview: @Composable (OverviewPanelInput) -> Unit = { input ->
        OverviewPanel(
            overview = input.overview,
            activeOverviewTask = input.activeOverviewTask,
            streamingOverviewText = input.streamingOverviewText,
            streamingProgress = input.streamingProgress,
            errorMessage = input.errorMessage,
            onGenerateOverview = input.onGenerateOverview,
            onCancelTask = input.onCancelTask,
            onJumpToBilibili = input.onJumpToBilibili,
            activeAsrTask = input.activeAsrTask,
            chainingAsrForOverview = input.chainingAsrForOverview,
            asrProgress = input.asrProgress,
            costGuardMessage = input.costGuardMessage,
            aiProviderConfigured = input.aiProviderConfigured,
            hasSubtitles = input.hasSubtitles,
            asrEligible = input.asrEligible,
            overviewAiSummary = input.overviewAiSummary,
            overviewAiChapters = input.overviewAiChapters,
            overviewAiQuotes = input.overviewAiQuotes,
            summaryIncludeComments = input.summaryIncludeComments,
            summaryIncludeDanmaku = input.summaryIncludeDanmaku,
            highlights = input.highlights,
            onForceRefresh = input.onForceRefresh,
            onConfirmCostGuard = input.onConfirmCostGuard,
            onDismissCostGuard = input.onDismissCostGuard,
            onCancelAsrChain = input.onCancelAsrChain,
            onSaveQuoteToNotes = input.onSaveQuoteToNotes,
            onOpenAiSettings = input.onOpenAiSettings
        )
    },
    val chat: @Composable (ChatPanelInput) -> Unit = { input ->
        ChatPanel(input = input)
    },
    val notes: @Composable (NotesPanelInput) -> Unit = { input ->
        NotesPanel(
            noteDraft = input.noteDraft,
            onNoteDraftChange = input.onNoteDraftChange,
            saving = input.saving,
            savedNotice = input.savedNotice,
            highlights = input.highlights,
            onSaveNow = input.onSaveNow,
            onDeleteHighlight = input.onDeleteHighlight,
            onJumpToBilibili = input.onJumpToBilibili,
            onRequestFullSheet = input.onRequestFullSheet,
            clip = input.clip,
            overview = input.overview,
            cues = input.cues,
            secondaryCues = input.secondaryCues,
            settings = input.settings,
            onFlushDraft = input.onFlushDraft
        )
    }
)

@Composable
internal fun ReaderSubtitlesPanel(
    clip: VideoClip,
    cues: List<SubtitleCue>,
    secondaryCues: List<SubtitleCue>,
    subtitleLoading: Boolean,
    activeAsrTask: ActiveTaskItem?,
    asrProgress: String,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSelectTrack: (String) -> Unit,
    onCancelTask: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier
) {
    SubtitlePanel(
        clip = clip,
        cues = cues,
        secondaryCues = secondaryCues,
        subtitleLoading = subtitleLoading,
        activeAsrTask = activeAsrTask,
        asrProgress = asrProgress,
        searchQuery = searchQuery,
        onSearchQueryChange = onSearchQueryChange,
        onSelectTrack = onSelectTrack,
        onCancelTask = onCancelTask,
        onJumpToBilibili = onJumpToBilibili,
        onOpenAuthLogin = onOpenAuthLogin,
        onRequestFullSheet = onRequestFullSheet,
        bilingualEnabled = secondaryCues.isNotEmpty(),
        modifier = modifier
    )
}

@Composable
internal fun ReaderOverviewPanel(
    overview: OverviewAnalysisModel?,
    activeOverviewTask: ActiveTaskItem?,
    streamingOverviewText: String,
    streamingProgress: String,
    errorMessage: String?,
    onGenerateOverview: () -> Unit,
    onCancelTask: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    modifier: Modifier = Modifier
) {
    OverviewPanel(
        overview = overview,
        activeOverviewTask = activeOverviewTask,
        streamingOverviewText = streamingOverviewText,
        streamingProgress = streamingProgress,
        errorMessage = errorMessage,
        onGenerateOverview = onGenerateOverview,
        onCancelTask = onCancelTask,
        onJumpToBilibili = onJumpToBilibili,
        modifier = modifier
    )
}

@Composable
internal fun ReaderChatPanel(
    messages: List<ChatMessageItem>,
    activeConversationTitle: String,
    activeChatTask: ActiveTaskItem?,
    streamingText: String,
    streamingThinking: String,
    streamingProgress: String,
    draftInput: String,
    onDraftInputChange: (String) -> Unit,
    errorMessage: String?,
    onSendMessage: () -> Unit,
    onCancelTask: (String) -> Unit,
    onOpenConversationHistory: () -> Unit,
    onNewConversation: () -> Unit,
    onRequestFullSheet: () -> Unit,
    pendingQuote: SubtitleQuoteDraft? = null,
    onClearPendingQuote: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val mappedMessages = remember(messages) {
        messages.mapIndexed { idx, item ->
            ChatMessageRecord(
                id = "legacy_${idx}_${item.role}_${item.content.hashCode()}",
                role = item.role,
                content = item.content,
                thinking = item.thinking.takeIf { it.isNotBlank() },
                stopped = item.stopped
            )
        }
    }
    val mappedDraft = remember(draftInput, pendingQuote) {
        ChatComposerDraft(
            text = draftInput,
            quote = pendingQuote?.let(ChatQuoteAttachment::fromSubtitleQuote)
        )
    }
    ChatPanel(
        input = ChatPanelInput(
            messages = mappedMessages,
            activeConversationTitle = activeConversationTitle,
            activeChatTask = activeChatTask,
            streamingText = streamingText,
            streamingThinking = streamingThinking,
            streamingProgress = streamingProgress,
            draft = mappedDraft,
            onDraftChange = { next ->
                if (next.text != draftInput) onDraftInputChange(next.text)
                if (next.quote == null && pendingQuote != null) onClearPendingQuote()
            },
            errorMessage = errorMessage,
            onSendMessage = onSendMessage,
            onSendQuickPrompt = { prompt ->
                onDraftInputChange(prompt)
                onSendMessage()
            },
            onCancelTask = onCancelTask,
            onOpenConversationHistory = onOpenConversationHistory,
            onNewConversation = onNewConversation,
            onRequestFullSheet = onRequestFullSheet
        ),
        modifier = modifier
    )
}

@Composable
internal fun ReaderNotesPanel(
    noteDraft: String,
    onNoteDraftChange: (String) -> Unit,
    saving: Boolean,
    savedNotice: String?,
    highlights: List<HighlightItem>,
    onSaveNow: () -> Unit,
    onDeleteHighlight: (String) -> Unit,
    onJumpToBilibili: (Double) -> Unit,
    onRequestFullSheet: () -> Unit,
    modifier: Modifier = Modifier
) {
    NotesPanel(
        noteDraft = noteDraft,
        onNoteDraftChange = onNoteDraftChange,
        saving = saving,
        savedNotice = savedNotice,
        highlights = highlights,
        onSaveNow = onSaveNow,
        onDeleteHighlight = onDeleteHighlight,
        onJumpToBilibili = onJumpToBilibili,
        onRequestFullSheet = onRequestFullSheet,
        modifier = modifier
    )
}

@Composable
internal fun ReaderConversationHistoryPanel(
    conversations: List<ConversationSummaryModel>,
    activeConversationId: String,
    loading: Boolean,
    onSelectConversation: (ConversationSummaryModel) -> Unit,
    onNewConversation: () -> Unit,
    onDeleteConversation: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    ChatHistorySubpage(
        conversations = conversations,
        activeConversationId = activeConversationId,
        loading = loading,
        onSelectConversation = onSelectConversation,
        onNewConversation = onNewConversation,
        onDeleteConversation = onDeleteConversation,
        modifier = modifier
    )
}

@Composable
internal fun MultiPagePickerDialog(
    pages: List<VideoPageItem>,
    currentPageIndex: Int,
    currentCid: Long,
    onSelectPage: (VideoPageItem) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag("reader_multip_picker"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "分 P 选集",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary
                )
                Text(
                    text = "${pages.size} P",
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            }
        },
        text = {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
            ) {
                itemsIndexed(
                    items = pages,
                    key = { index, page -> "${page.pageIndex}_${page.cid}_$index" }
                ) { index, page ->
                    val effectiveIndex = if (page.pageIndex > 0) page.pageIndex else index + 1
                    val selected = (currentCid > 0L && page.cid == currentCid) ||
                        (effectiveIndex == currentPageIndex)
                    val shape = RoundedCornerShape(BiliScriptRadius.md)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(shape)
                            .background(if (selected) colors.accentSoft else colors.surface2)
                            .clickable { onSelectPage(page) }
                            .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                            .testTag("reader_multip_item_$effectiveIndex"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        Text(
                            text = "P$effectiveIndex",
                            style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                            color = if (selected) colors.accent else colors.textSecondary
                        )
                        Text(
                            text = page.title.ifBlank { "第 $effectiveIndex 部分" },
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (selected) colors.accent else colors.textPrimary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                onClick = onDismiss
            )
        }
    )
}
