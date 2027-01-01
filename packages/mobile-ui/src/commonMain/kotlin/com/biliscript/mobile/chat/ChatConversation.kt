package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.AsrProgressBar
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.widgets.LocalQuizHistory
import com.biliscript.mobile.widgets.QuizHistory

// 键和角色只依赖消息结构。流式正文在可见消息或已打开的来源面板内读取。
internal class ChatRows(
    val count: Int,
    val key: (Int) -> String,
    val isQuestion: (Int) -> Boolean,
    val read: (Int) -> ChatRow?
)

internal sealed interface ChatRow {
    val id: String

    class Question(
        override val id: String,
        val text: String,
        val quote: ChatQuoteAttachment?,
        val images: List<ChatImageAttachment>,
        val attachments: List<ChatTextAttachment>,
        val segmentLabel: String? = null,
        val edit: ((String) -> Unit)?
    ) : ChatRow

    class Answer(
        override val id: String,
        val reply: ChatReply,
        val streaming: Boolean,
        val notice: String?,
        val startedAt: Long?,
        val regenerate: () -> Unit,
        val bodyTag: String? = null,
        val retryTag: String? = null,
        val quizHistory: QuizHistory? = null
    ) : ChatRow
}

internal class ChatMessageActions(
    val onOpenUrl: (String) -> Unit,
    val onQuote: (ChatQuoteAttachment) -> Unit,
    val onJumpToTime: (Double) -> Unit,
    val onExpand: () -> Unit = {},
    val activeSpeechId: String?,
    val onRead: ((String, String) -> Unit)?,
    val readSelection: ((String, String) -> Unit)? = onRead,
    val autoReadMenu: (@Composable () -> Unit)?
)

internal class ChatTranscription(val progress: String, val fraction: Double?)

@Composable
internal fun ChatConversation(
    rows: ChatRows,
    messages: LazyListState,
    follow: ChatFollowState,
    selection: ChatSelection,
    preview: ChatAttachmentPreview,
    actions: ChatMessageActions,
    busy: Boolean,
    sendOnEnter: Boolean,
    videoTitle: String?,
    diagramSeekLimit: Double?,
    questions: List<String>,
    onQuestion: (String) -> Unit,
    imeVisible: Boolean,
    followUps: ChatFollowUpActions<*>?,
    bannerError: String?,
    modifier: Modifier = Modifier,
    overview: (@Composable (Modifier) -> Unit)? = null,
    header: (@Composable () -> Unit)? = null,
    beforeMessages: (LazyListScope.() -> Unit)? = null,
    pendingSegmentDividerLabel: String? = null,
    hasTimelineContent: Boolean = false,
    emptyContent: (@Composable () -> Unit)? = null,
    setup: (@Composable () -> Unit)? = null,
    libraryAvailable: Boolean = false,
    transcription: ChatTranscription? = null,
    composer: @Composable () -> Unit
) {
    preview.Dialogs()
    var sourceRow by remember(selection) { mutableStateOf<SourceRow?>(null) }
    sourceRow?.let { selected ->
        ConversationSources(rows, selected, actions.onOpenUrl) { sourceRow = null }
    }
    val empty = rows.count == 0
    val hasScrollableContent = !empty || hasTimelineContent || !pendingSegmentDividerLabel.isNullOrBlank()
    val keyboardQuestions = questions.isNotEmpty() && imeVisible
    Column(modifier.fillMaxSize().testTag("reader_chat_panel").then(selection.dismissOnOutsideTap())) {
        header?.invoke()
        ChatMessages(messages, follow, hasScrollableContent, Modifier.weight(1f)) {
            if (overview != null) {
                item(key = "video_overview") {
                    overview(if (empty && transcription == null) Modifier.fillParentMaxHeight() else Modifier)
                }
            }
            beforeMessages?.invoke(this)
            if (empty && !hasTimelineContent && pendingSegmentDividerLabel.isNullOrBlank() && overview == null) {
                if (videoTitle == null) {
                    item(key = "chat_empty") {
                        GeneralChatEmpty(
                            hint = if (libraryAvailable) "可直接提问，或粘贴 B 站视频链接、查询收藏与观看历史" else null,
                            unconfigured = setup
                        )
                    }
                } else if (setup != null) {
                    item(key = "chat_empty") {
                        Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) { setup() }
                    }
                }
            }
            if (empty && emptyContent != null) item(key = "examples") { emptyContent() }
            items(count = rows.count, key = rows.key, contentType = rows.isQuestion) { index ->
                when (val row = rows.read(index)) {
                    null -> Unit
                    is ChatRow.Question -> Column(Modifier.fillMaxWidth()) {
                        row.segmentLabel?.takeIf { it.isNotBlank() }?.let { label ->
                            ChatSegmentDivider(label)
                        }
                        ChatUserMessageView(
                            id = row.id,
                            displayText = row.text,
                            quote = row.quote,
                            busy = busy,
                            sendOnEnter = sendOnEnter,
                            onEditAndResend = row.edit,
                            attachments = if (row.images.isEmpty() && row.attachments.isEmpty()) null else { maxWidth ->
                                ChatUserAttachments(row.id, row.images, row.attachments, maxWidth, preview)
                            },
                            onRequestFullSheet = actions.onExpand
                        )
                    }
                    is ChatRow.Answer -> {
                        val id = row.id
                        val key = rows.key(index)
                        CompositionLocalProvider(LocalQuizHistory provides row.quizHistory) {
                            ChatAssistantMessageView(
                                id = id,
                                message = row.reply,
                                isStreaming = row.streaming,
                                notice = row.notice,
                                processStartedAtMs = row.startedAt,
                                busy = busy,
                                videoTitle = videoTitle.orEmpty(),
                                onJumpToTime = actions.onJumpToTime,
                                onOpenUrl = actions.onOpenUrl,
                                onShowSources = { sourceRow = SourceRow(index, key) },
                                onRegenerate = row.regenerate,
                                onQuoteSelection = actions.onQuote,
                                isReading = actions.activeSpeechId == id,
                                onToggleRead = actions.onRead?.let { read ->
                                    { read(id, speechTextFromMarkdown(row.reply.content)) }
                                },
                                onReadSelection = actions.readSelection?.let { read -> { text -> read(id, text) } },
                                selectionActive = selection.id == id,
                                onEnterSelection = {
                                    if (!row.streaming && row.reply.content.isNotBlank()) selection.enter(id)
                                },
                                onExitSelection = { selection.exit(id) },
                                onSelectionBoundsChanged = { selection.update(id, it) },
                                isVideoContext = videoTitle != null,
                                diagramSeekLimit = diagramSeekLimit,
                                autoReadMenu = actions.autoReadMenu,
                                bodyTag = row.bodyTag
                            )
                        }
                        if (row.reply.stopped && row.retryTag != null) {
                            BiliSecondaryButton("重试", row.regenerate, Modifier.testTag(row.retryTag), enabled = !busy)
                        }
                    }
                }
            }
            if (transcription != null) {
                item(key = "chat_transcription") {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                        Text(
                            text = transcription.progress.ifBlank { "正在转写视频，完成后将发送问题…" },
                            style = MaterialTheme.typography.bodyMedium,
                            color = BiliScriptTheme.colors.textSecondary,
                            modifier = Modifier.testTag("chat_transcription")
                        )
                        AsrProgressBar(
                            fraction = transcription.fraction,
                            modifier = Modifier.fillMaxWidth().testTag("chat_transcription_progress_bar")
                        )
                    }
                }
            }
            if (questions.isNotEmpty() && !keyboardQuestions) {
                item(key = "chat_questions") { ChatQuickPromptsColumn(questions, onQuestion) }
            }
            pendingSegmentDividerLabel?.takeIf { it.isNotBlank() }?.let { label ->
                item(key = "pending_segment_divider") {
                    ChatSegmentDivider(label)
                }
            }
        }
        ChatError(bannerError)
        if (keyboardQuestions) {
            ChatQuickPromptsRow(
                questions, onQuestion,
                Modifier.padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
            )
        }
        followUps?.let { ChatFollowUpList(it) }
        composer()
    }
}

private class SourceRow(val index: Int, val key: String)

@Composable
private fun ConversationSources(rows: ChatRows, selected: SourceRow, openUrl: (String) -> Unit, close: () -> Unit) {
    // 流式追问可插到当前回答之前。移动后按键找回回答，不能把来源换成相邻消息。
    val index = selected.index.takeIf { it < rows.count && rows.key(it) == selected.key }
        ?: (0 until rows.count).firstOrNull { rows.key(it) == selected.key }
    val steps = (index?.let(rows.read) as? ChatRow.Answer)?.reply?.toolSteps.orEmpty()
    val sources = remember(steps) { collectChatSources(steps) }
    if (sources.isEmpty()) LaunchedEffect(selected) { close() }
    else ChatSourcesSheet(sources, openUrl, close)
}

@Composable
private fun ChatSegmentDivider(label: String) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = BiliScriptSpacing.related, bottom = BiliScriptSpacing.detail)
            .testTag("chat_segment_divider"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            thickness = 0.5.dp,
            color = colors.border
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = colors.textFaint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        HorizontalDivider(
            modifier = Modifier.weight(1f),
            thickness = 0.5.dp,
            color = colors.border
        )
    }
}
