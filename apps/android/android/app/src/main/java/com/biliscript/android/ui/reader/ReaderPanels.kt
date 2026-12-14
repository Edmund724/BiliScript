package com.biliscript.android.ui.reader

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.HighlightItem
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.android.model.VideoPageItem
import com.biliscript.android.ui.navigation.formatTimestampSeconds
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
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.editorialQuoteStyle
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

internal data class ReaderPanelSlots(
    val subtitles: @Composable (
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
        onRequestFullSheet: () -> Unit
    ) -> Unit = { clip, cues, secondaryCues, subtitleLoading, activeAsrTask, asrProgress, searchQuery, onSearchQueryChange, onSelectTrack, onCancelTask, onJumpToBilibili, onOpenAuthLogin, onRequestFullSheet ->
        ReaderSubtitlesPanel(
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
            onRequestFullSheet = onRequestFullSheet
        )
    },
    val overview: @Composable (
        overview: OverviewAnalysisModel?,
        activeOverviewTask: ActiveTaskItem?,
        streamingOverviewText: String,
        streamingProgress: String,
        errorMessage: String?,
        onGenerateOverview: () -> Unit,
        onCancelTask: (String) -> Unit,
        onJumpToBilibili: (Double) -> Unit
    ) -> Unit = { overview, activeOverviewTask, streamingOverviewText, streamingProgress, errorMessage, onGenerateOverview, onCancelTask, onJumpToBilibili ->
        ReaderOverviewPanel(
            overview = overview,
            activeOverviewTask = activeOverviewTask,
            streamingOverviewText = streamingOverviewText,
            streamingProgress = streamingProgress,
            errorMessage = errorMessage,
            onGenerateOverview = onGenerateOverview,
            onCancelTask = onCancelTask,
            onJumpToBilibili = onJumpToBilibili
        )
    },
    val chat: @Composable (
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
        onRequestFullSheet: () -> Unit
    ) -> Unit = { messages, activeConversationTitle, activeChatTask, streamingText, streamingThinking, streamingProgress, draftInput, onDraftInputChange, errorMessage, onSendMessage, onCancelTask, onOpenConversationHistory, onNewConversation, onRequestFullSheet ->
        ReaderChatPanel(
            messages = messages,
            activeConversationTitle = activeConversationTitle,
            activeChatTask = activeChatTask,
            streamingText = streamingText,
            streamingThinking = streamingThinking,
            streamingProgress = streamingProgress,
            draftInput = draftInput,
            onDraftInputChange = onDraftInputChange,
            errorMessage = errorMessage,
            onSendMessage = onSendMessage,
            onCancelTask = onCancelTask,
            onOpenConversationHistory = onOpenConversationHistory,
            onNewConversation = onNewConversation,
            onRequestFullSheet = onRequestFullSheet
        )
    },
    val notes: @Composable (
        noteDraft: String,
        onNoteDraftChange: (String) -> Unit,
        saving: Boolean,
        savedNotice: String?,
        highlights: List<HighlightItem>,
        onSaveNow: () -> Unit,
        onDeleteHighlight: (String) -> Unit,
        onJumpToBilibili: (Double) -> Unit,
        onRequestFullSheet: () -> Unit
    ) -> Unit = { noteDraft, onNoteDraftChange, saving, savedNotice, highlights, onSaveNow, onDeleteHighlight, onJumpToBilibili, onRequestFullSheet ->
        ReaderNotesPanel(
            noteDraft = noteDraft,
            onNoteDraftChange = onNoteDraftChange,
            saving = saving,
            savedNotice = savedNotice,
            highlights = highlights,
            onSaveNow = onSaveNow,
            onDeleteHighlight = onDeleteHighlight,
            onJumpToBilibili = onJumpToBilibili,
            onRequestFullSheet = onRequestFullSheet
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
    val colors = BiliScriptTheme.colors
    val filteredEntries = remember(cues, secondaryCues, searchQuery) {
        val trimmed = searchQuery.trim()
        cues.mapIndexedNotNull { index, cue ->
            val secondary = secondaryCues.getOrNull(index)?.content.orEmpty()
            if (trimmed.isEmpty() ||
                cue.content.contains(trimmed, ignoreCase = true) ||
                secondary.contains(trimmed, ignoreCase = true)
            ) {
                Triple(index, cue, secondary)
            } else {
                null
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_subtitles_panel")
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.sm),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                val loginRequired = isBiliLoginRequiredForSubtitles(clip)
                val isUpowerExclusive = clip.noSubtitleReason?.trim() == "upower-exclusive"
                val (statusLabel, statusTone) = when {
                    activeAsrTask != null -> {
                        val label = asrProgress.ifBlank { activeAsrTask.progress.ifBlank { "语音转写中" } }
                        label to BiliStatusTone.ACCENT
                    }
                    subtitleLoading -> "正在获取字幕" to BiliStatusTone.ACCENT
                    loginRequired -> formatNoSubtitleReason("bili-login-required") to BiliStatusTone.WARN
                    isUpowerExclusive -> formatNoSubtitleReason("upower-exclusive") to BiliStatusTone.WARN
                    clip.subtitleFetchState == "error" -> (
                        if (clip.noSubtitleReason.isNullOrBlank()) "字幕加载失败"
                        else formatNoSubtitleReason(clip.noSubtitleReason)
                    ) to BiliStatusTone.DANGER
                    cues.isNotEmpty() -> {
                        val countText = if (searchQuery.isNotBlank()) {
                            "${filteredEntries.size}/${cues.size} 条匹配"
                        } else {
                            "字幕就绪 · ${cues.size} 条"
                        }
                        countText to BiliStatusTone.SUCCESS
                    }
                    clip.subtitleFetchState == "empty" -> formatNoSubtitleReason(clip.noSubtitleReason) to BiliStatusTone.NEUTRAL
                    clip.subtitleTracks.isNotEmpty() -> "检测到 ${clip.subtitleTracks.size} 条字幕轨" to BiliStatusTone.ACCENT
                    else -> formatNoSubtitleReason(clip.noSubtitleReason) to BiliStatusTone.NEUTRAL
                }
                BiliStatusDot(
                    label = statusLabel,
                    tone = statusTone,
                    modifier = Modifier.weight(1f)
                )
                if (activeAsrTask != null) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
                    BiliDangerButton(
                        text = "取消",
                        onClick = { onCancelTask(activeAsrTask.requestId) }
                    )
                } else if (loginRequired) {
                    Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
                    BiliSecondaryButton(
                        text = "去登录",
                        onClick = onOpenAuthLogin,
                        modifier = Modifier.testTag("reader_subtitle_login_button")
                    )
                }
            }

            if (clip.subtitleTracks.size > 1) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    clip.subtitleTracks.forEach { track ->
                        val selected = track.id == clip.selectedSubtitleId
                        val shape = RoundedCornerShape(BiliScriptRadius.pill)
                        Surface(
                            modifier = Modifier
                                .heightIn(min = BiliScriptTouchMin)
                                .clip(shape)
                                .selectable(
                                    selected = selected,
                                    role = Role.Tab,
                                    onClick = { if (!selected) onSelectTrack(track.id) }
                                ),
                            shape = shape,
                            color = if (selected) colors.accentSoft else colors.surface2,
                            border = BorderStroke(
                                1.dp,
                                if (selected) colors.accent.copy(alpha = 0.25f) else colors.border
                            ),
                            tonalElevation = 0.dp
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier.padding(horizontal = BiliScriptSpacing.md)
                            ) {
                                Text(
                                    text = track.label.ifBlank { track.language.ifBlank { track.id } },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (selected) colors.accent else colors.textSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }

            OutlinedTextField(
                value = searchQuery,
                onValueChange = onSearchQueryChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .onFocusChanged { state ->
                        if (state.isFocused) onRequestFullSheet()
                    }
                    .testTag("reader_subtitle_search"),
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                placeholder = {
                    Text(
                        text = "搜索字幕关键词",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textFaint
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = null,
                        tint = colors.textFaint,
                        modifier = Modifier.size(18.dp)
                    )
                },
                trailingIcon = if (searchQuery.isNotEmpty()) {
                    {
                        BiliTouchIconButton(
                            onClick = { onSearchQueryChange("") },
                            contentDescription = "清空字幕搜索",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                } else {
                    null
                },
                shape = RoundedCornerShape(BiliScriptRadius.md),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.card,
                    unfocusedContainerColor = colors.card,
                    focusedBorderColor = colors.accent,
                    unfocusedBorderColor = colors.border,
                    cursorColor = colors.accent
                )
            )
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .testTag("reader_subtitles_list"),
            contentPadding = PaddingValues(BiliScriptSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            if (filteredEntries.isEmpty()) {
                item(key = "subtitle_empty_state") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        val loginRequired = isBiliLoginRequiredForSubtitles(clip)
                        val isUpowerExclusive = clip.noSubtitleReason?.trim() == "upower-exclusive"
                        val emptyText = when {
                            subtitleLoading -> "正在加载字幕内容..."
                            searchQuery.isNotBlank() -> "未找到包含“$searchQuery”的字幕片段。"
                            loginRequired ->
                                "该视频字幕需登录 B 站账号后读取，请前往登录后重试。"
                            isUpowerExclusive ->
                                "该视频为充电专属内容，请在 B 站确认观看权限后重试。"
                            clip.subtitleFetchState == "error" ->
                                "字幕请求失败，请检查网络连接后重试。"
                            else -> "该视频暂未提供字幕内容。"
                        }
                        Text(
                            text = emptyText,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            } else {
                items(
                    items = filteredEntries,
                    key = { (index, cue, _) -> "${index}_${cue.from}" }
                ) { (index, cue, secondary) ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(colors.card)
                            .clickable { onJumpToBilibili(cue.from) }
                            .padding(horizontal = BiliScriptSpacing.md, vertical = 10.dp)
                            .testTag("reader_subtitle_cue_$index"),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
                    ) {
                        Text(
                            text = formatTimestampSeconds(cue.from),
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.timeAccent,
                            modifier = Modifier.padding(top = 2.dp)
                        )
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                text = cue.content,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary
                            )
                            if (secondary.isNotBlank()) {
                                Text(
                                    text = secondary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary
                                )
                            }
                        }
                    }
                }
            }
        }
    }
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
    val colors = BiliScriptTheme.colors
    val palette = BiliScriptTheme.palette

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_overview_panel"),
        contentPadding = PaddingValues(BiliScriptSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
    ) {
        if (activeOverviewTask != null) {
            item(key = "overview_active_task") {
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
                            label = streamingProgress.ifBlank {
                                activeOverviewTask.progress.ifBlank { "正在生成章节概览..." }
                            },
                            tone = BiliStatusTone.ACCENT,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
                        BiliDangerButton(
                            text = "停止",
                            onClick = { onCancelTask(activeOverviewTask.requestId) },
                            modifier = Modifier.testTag("reader_overview_cancel")
                        )
                    }
                    val previewText = streamingOverviewText.ifBlank { activeOverviewTask.partialText }
                    if (previewText.isNotBlank()) {
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                        Text(
                            text = previewText,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                            maxLines = 8,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }

        if (!errorMessage.isNullOrBlank()) {
            item(key = "overview_error") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                        .background(colors.dangerSoft)
                        .padding(BiliScriptSpacing.md)
                ) {
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger
                    )
                }
            }
        }

        if (overview == null) {
            if (activeOverviewTask == null) {
                item(key = "overview_empty") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = "暂无章节概览",
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.textPrimary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                        Text(
                            text = "基于当前视频字幕提炼核心摘要、分章目录与关键金句。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                        BiliPrimaryButton(
                            text = "生成章节概览",
                            onClick = onGenerateOverview,
                            modifier = Modifier.testTag("reader_overview_generate")
                        )
                    }
                }
            }
        } else {
            if (overview.summary.isNotBlank()) {
                item(key = "overview_summary") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        BiliSectionHeader(title = "内容摘要")
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                        Text(
                            text = overview.summary,
                            style = MaterialTheme.typography.bodyLarge,
                            color = colors.textPrimary
                        )
                    }
                }
            }

            if (overview.chapters.isNotEmpty()) {
                item(key = "overview_chapters_header") {
                    BiliSectionHeader(
                        title = "章节目录",
                        trailing = {
                            Text(
                                text = "${overview.chapters.size}",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                    )
                }
                itemsIndexed(
                    items = overview.chapters,
                    key = { index, chapter -> "chapter_${index}_${chapter.timeSec}" }
                ) { index, chapter ->
                    BiliSurfaceCard(
                        onClick = { onJumpToBilibili(chapter.timeSec) },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("reader_overview_chapter_$index"),
                        contentPadding = PaddingValues(BiliScriptSpacing.md)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                        ) {
                            Text(
                                text = formatTimestampSeconds(chapter.timeSec),
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.timeAccent
                            )
                            Text(
                                text = chapter.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.textPrimary,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        if (chapter.summary.isNotBlank()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                            Text(
                                text = chapter.summary,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }

            if (overview.quotes.isNotEmpty()) {
                item(key = "overview_quotes_header") {
                    BiliSectionHeader(title = "关键金句")
                }
                itemsIndexed(
                    items = overview.quotes,
                    key = { index, quote -> "quote_${index}_${quote.content.hashCode()}" }
                ) { _, quote ->
                    BiliSurfaceCard(
                        onClick = quote.timeSec?.let { time -> { onJumpToBilibili(time) } },
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(BiliScriptSpacing.md)
                    ) {
                        Text(
                            text = quote.content,
                            style = editorialQuoteStyle(palette),
                            color = colors.textPrimary
                        )
                        if (quote.timeSec != null) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                            Text(
                                text = formatTimestampSeconds(quote.timeSec),
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.timeAccent
                            )
                        }
                    }
                }
            }

            if (overview.communitySupplement.isNotEmpty()) {
                item(key = "overview_community") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        BiliSectionHeader(title = "社区补充")
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                        overview.communitySupplement.forEachIndexed { index, entry ->
                            if (index > 0) {
                                HorizontalDivider(
                                    color = colors.border,
                                    modifier = Modifier.padding(vertical = BiliScriptSpacing.xs)
                                )
                            }
                            Text(
                                text = entry,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }

            item(key = "overview_regenerate") {
                BiliSecondaryButton(
                    text = "重新生成概览",
                    onClick = onGenerateOverview,
                    busy = activeOverviewTask != null,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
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
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val busy = activeChatTask != null
    val effectiveStreamingText = streamingText.ifBlank { activeChatTask?.partialText.orEmpty() }
    val effectiveStreamingThinking = streamingThinking.ifBlank { activeChatTask?.partialThinking.orEmpty() }
    val effectiveProgress = streamingProgress.ifBlank { activeChatTask?.progress.orEmpty() }

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_chat_panel")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
        ) {
            Text(
                text = activeConversationTitle.ifBlank { "当前对话" },
                style = MaterialTheme.typography.titleSmall,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = BiliScriptSpacing.xs)
            )
            BiliTouchIconButton(
                onClick = onOpenConversationHistory,
                contentDescription = "切换对话历史",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("reader_chat_history_button")
            ) {
                Icon(
                    imageVector = Icons.Rounded.History,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
            BiliTouchIconButton(
                onClick = onNewConversation,
                contentDescription = "开启新对话",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("reader_chat_new_button")
            ) {
                Icon(
                    imageVector = Icons.Rounded.Add,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .testTag("reader_chat_messages"),
            contentPadding = PaddingValues(BiliScriptSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
        ) {
            if (messages.isEmpty() && !busy && effectiveStreamingText.isBlank()) {
                item(key = "chat_empty") {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = "围绕视频内容提问",
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.textPrimary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                        Text(
                            text = "结合字幕和章节脉络回答细节问题，对话记录会自动保存在本地。",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            } else {
                itemsIndexed(
                    items = messages,
                    key = { index, message -> "msg_${index}_${message.role}_${message.content.hashCode()}" }
                ) { _, message ->
                    val isUser = message.role == "user"
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(BiliScriptRadius.lg),
                        color = if (isUser) colors.accentSoft else colors.card,
                        border = BorderStroke(
                            1.dp,
                            if (isUser) colors.accent.copy(alpha = 0.22f) else colors.border
                        ),
                        tonalElevation = 0.dp
                    ) {
                        Column(
                            modifier = Modifier.padding(BiliScriptSpacing.md),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                        ) {
                            Text(
                                text = if (isUser) "提问" else "回答",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (isUser) colors.accent else colors.textSecondary
                            )
                            if (message.thinking.isNotBlank()) {
                                Text(
                                    text = message.thinking,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textFaint
                                )
                            }
                            if (message.content.isNotBlank()) {
                                Text(
                                    text = message.content,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textPrimary
                                )
                            }
                            if (message.stopped) {
                                Text(
                                    text = "已停止生成",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.textFaint
                                )
                            }
                        }
                    }
                }
            }

            if (busy || effectiveStreamingText.isNotBlank() || effectiveStreamingThinking.isNotBlank()) {
                item(key = "chat_streaming") {
                    BiliSurfaceCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("reader_chat_streaming")
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            BiliStatusDot(
                                label = effectiveProgress.ifBlank { "正在生成回答..." },
                                tone = BiliStatusTone.ACCENT,
                                modifier = Modifier.weight(1f)
                            )
                            if (activeChatTask != null) {
                                BiliTouchIconButton(
                                    onClick = { onCancelTask(activeChatTask.requestId) },
                                    contentDescription = "停止生成",
                                    tint = colors.danger,
                                    modifier = Modifier.testTag("reader_chat_cancel")
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Stop,
                                        contentDescription = null,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                        if (effectiveStreamingThinking.isNotBlank()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                            Text(
                                text = effectiveStreamingThinking,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textFaint
                            )
                        }
                        if (effectiveStreamingText.isNotBlank()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                            Text(
                                text = effectiveStreamingText,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary
                            )
                        }
                    }
                }
            }
        }

        if (!errorMessage.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.xs)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .background(colors.dangerSoft)
                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
            ) {
                Text(
                    text = errorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger
                )
            }
        }

        HorizontalDivider(color = colors.border, thickness = 1.dp)

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.card)
                .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
                .testTag("reader_chat_input_bar"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            OutlinedTextField(
                value = draftInput,
                onValueChange = onDraftInputChange,
                modifier = Modifier
                    .weight(1f)
                    .onFocusChanged { state ->
                        if (state.isFocused) onRequestFullSheet()
                    }
                    .testTag("reader_chat_input"),
                maxLines = 4,
                enabled = !busy,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                placeholder = {
                    Text(
                        text = "向视频提问...",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textFaint
                    )
                },
                shape = RoundedCornerShape(BiliScriptRadius.md),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = colors.surface2,
                    unfocusedContainerColor = colors.surface2,
                    disabledContainerColor = colors.surface3,
                    focusedBorderColor = colors.accent,
                    unfocusedBorderColor = colors.border,
                    cursorColor = colors.accent
                ),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(
                    onSend = {
                        if (draftInput.isNotBlank() && !busy) onSendMessage()
                    }
                )
            )
            if (activeChatTask != null) {
                BiliTouchIconButton(
                    onClick = { onCancelTask(activeChatTask.requestId) },
                    contentDescription = "停止生成",
                    tint = colors.danger,
                    modifier = Modifier.testTag("reader_chat_send")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Stop,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
            } else {
                BiliTouchIconButton(
                    onClick = onSendMessage,
                    contentDescription = "发送提问",
                    enabled = draftInput.isNotBlank(),
                    active = draftInput.isNotBlank(),
                    tint = colors.accent,
                    modifier = Modifier.testTag("reader_chat_send")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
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
    val colors = BiliScriptTheme.colors

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_notes_panel"),
        contentPadding = PaddingValues(BiliScriptSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
    ) {
        item(key = "notes_editor") {
            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                BiliSectionHeader(
                    title = "笔记草稿",
                    trailing = {
                        val (label, tone) = when {
                            saving -> "保存中" to BiliStatusTone.ACCENT
                            !savedNotice.isNullOrBlank() -> savedNotice to BiliStatusTone.SUCCESS
                            else -> "自动保存" to BiliStatusTone.NEUTRAL
                        }
                        BiliStatusDot(label = label, tone = tone)
                    }
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                OutlinedTextField(
                    value = noteDraft,
                    onValueChange = onNoteDraftChange,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 140.dp)
                        .onFocusChanged { state ->
                            if (state.isFocused) onRequestFullSheet()
                        }
                        .testTag("reader_notes_input"),
                    minLines = 5,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
                    placeholder = {
                        Text(
                            text = "记录视频要点与思考（支持 Markdown）...",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textFaint
                        )
                    },
                    shape = RoundedCornerShape(BiliScriptRadius.md),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2,
                        unfocusedContainerColor = colors.surface2,
                        focusedBorderColor = colors.accent,
                        unfocusedBorderColor = colors.border,
                        cursorColor = colors.accent
                    )
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                BiliSecondaryButton(
                    text = "保存笔记",
                    onClick = onSaveNow,
                    busy = saving,
                    modifier = Modifier.testTag("reader_notes_save_button")
                )
            }
        }

        item(key = "highlights_header") {
            BiliSectionHeader(
                title = "高亮摘录",
                trailing = if (highlights.isNotEmpty()) {
                    {
                        Text(
                            text = "${highlights.size}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textFaint
                        )
                    }
                } else {
                    null
                }
            )
        }

        if (highlights.isEmpty()) {
            item(key = "highlights_empty") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "暂无高亮摘录。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        } else {
            items(
                items = highlights,
                key = { it.id.ifBlank { "${it.createdAt}_${it.text.hashCode()}" } }
            ) { highlight ->
                BiliSurfaceCard(
                    onClick = highlight.from?.let { time -> { onJumpToBilibili(time) } },
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(
                        start = BiliScriptSpacing.md,
                        end = BiliScriptSpacing.xs,
                        top = BiliScriptSpacing.sm,
                        bottom = BiliScriptSpacing.sm
                    )
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top
                    ) {
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(vertical = BiliScriptSpacing.xs),
                            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                        ) {
                            if (highlight.from != null) {
                                Text(
                                    text = formatTimestampSeconds(highlight.from),
                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                    color = colors.timeAccent
                                )
                            }
                            Text(
                                text = highlight.text,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.textPrimary
                            )
                        }
                        BiliTouchIconButton(
                            onClick = { onDeleteHighlight(highlight.id) },
                            contentDescription = "删除摘录",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.DeleteOutline,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        }
    }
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
    val colors = BiliScriptTheme.colors

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .testTag("reader_conversation_history_panel"),
        contentPadding = PaddingValues(BiliScriptSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
    ) {
        item(key = "history_new_action") {
            BiliPrimaryButton(
                text = "开启新对话",
                onClick = onNewConversation,
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Add,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("reader_history_new_button")
            )
        }

        if (loading) {
            item(key = "history_loading") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = BiliScriptSpacing.xl),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(22.dp),
                        strokeWidth = 2.dp,
                        color = colors.accent
                    )
                }
            }
        } else if (conversations.isEmpty()) {
            item(key = "history_empty") {
                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "当前视频暂无历史对话。",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                }
            }
        } else {
            items(
                items = conversations,
                key = { it.id }
            ) { item ->
                val isSelected = item.id == activeConversationId
                Surface(
                    onClick = { onSelectConversation(item) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("reader_conversation_item_${item.id}"),
                    shape = RoundedCornerShape(BiliScriptRadius.lg),
                    color = if (isSelected) colors.accentSoft else colors.card,
                    border = BorderStroke(
                        1.dp,
                        if (isSelected) colors.accent.copy(alpha = 0.25f) else colors.border
                    ),
                    tonalElevation = 0.dp
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(
                                start = BiliScriptSpacing.md,
                                end = BiliScriptSpacing.xs,
                                top = BiliScriptSpacing.sm,
                                bottom = BiliScriptSpacing.sm
                            ),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                text = item.title.ifBlank { "未命名对话" },
                                style = MaterialTheme.typography.titleSmall.copy(
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium
                                ),
                                color = if (isSelected) colors.accent else colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = "${item.messageCount} 条消息",
                                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textFaint
                            )
                        }
                        BiliTouchIconButton(
                            onClick = { onDeleteConversation(item.id) },
                            contentDescription = "删除对话：${item.title.ifBlank { item.id }}",
                            tint = colors.textSecondary
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.DeleteOutline,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        }
    }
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
