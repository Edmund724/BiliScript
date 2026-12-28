package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.markdown.isSafeMarkdownUrl
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.tabularNumberStyle

@Immutable
internal data class MobileChatTurn(
    val question: String,
    val seconds: Double = 0.0,
    val answer: String = "",
    override val stopped: Boolean = false,
    override val thinking: String? = null,
    override val toolSteps: List<ChatToolStep> = emptyList(),
    override val processElapsedMs: Long? = null,
    val quote: ChatQuoteAttachment? = null,
    val notice: String? = null,
    val processStartedAtMs: Long? = null,
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val followUpQuestions: List<String> = emptyList(),
    val suggestions: List<String> = emptyList()
) : ChatReply, ChatProgress {
    override val content get() = answer
    override val partialText get() = answer
    override val partialThinking get() = thinking.orEmpty()
    override val partialToolSteps get() = toolSteps
}

private class MessageRow(val turn: Int, val question: Int?) {
    val id = when (question) {
        null -> "answer-$turn"
        0 -> "question-$turn"
        else -> "question-$turn-$question"
    }
}

internal class VideoChatContext(
    val selectedSeconds: Double,
    val trackLabel: String,
    val title: String,
    val onAsk: (String) -> Unit,
    val onJump: (Double) -> Unit,
    val sampleLanguage: String? = null,
    val overview: (@Composable () -> Unit)? = null,
    val headerAction: (@Composable () -> Unit)? = null,
    val autoQuestions: Boolean = true,
    val initialQuestions: List<String> = emptyList(),
    val overviewQuestions: List<String> = emptyList(),
    val diagramSeekLimit: Double? = null,
    val onQuoteContext: (() -> Unit)? = null
)

@Composable
private fun VideoChatContext.SelectedTime(modifier: Modifier = Modifier) {
    Text(
        "已选 ${formatTimestampSeconds(selectedSeconds)}", modifier.testTag("selected"),
        style = tabularNumberStyle(BiliScriptTheme.typography.listMetadata),
        color = BiliScriptTheme.colors.textSecondary,
        maxLines = 1
    )
}

@Composable
internal fun MobileChat(
    turns: List<MobileChatTurn>,
    busy: Boolean,
    draft: ChatComposerDraft,
    error: String?,
    conversationKey: String,
    onDraft: (ChatComposerDraft) -> Unit,
    onSubmit: (String) -> Unit,
    onEdit: (Int, String) -> Unit,
    onStop: () -> Unit,
    onRetry: (Int) -> Unit,
    modifier: Modifier = Modifier,
    video: VideoChatContext? = null,
    blocked: Boolean = false,
    listState: LazyListState? = null,
    unconfigured: (@Composable () -> Unit)? = null,
    activeSpeechId: String? = null,
    onRead: ((String, String) -> Unit)? = null,
    onOpenUrl: ((String) -> Unit)? = null,
    composerAction: (@Composable () -> Unit)? = null,
    attachmentActions: ChatAttachmentActions? = null,
    imageDecoder: ChatImageDecoder? = null,
    compaction: ChatCompactionActions? = null,
    voice: ChatDictation? = null,
    autoReadMenu: (@Composable () -> Unit)? = null,
    followUps: ChatFollowUpActions<*>? = null,
    sendOnEnter: Boolean = true,
    onEditFollowUp: ((row: Int, questionIndex: Int, replacement: String) -> Unit)? = null
) = key(conversationKey) {
    val colors = BiliScriptTheme.colors
    val messages = listState ?: rememberLazyListState()
    val disabled = busy || blocked || unconfigured != null || voice?.active == true
    val preview = remember(imageDecoder) { ChatAttachmentPreview(imageDecoder) }
    preview.Dialogs()
    val empty = turns.isEmpty() && video?.overview == null
    val uri = LocalUriHandler.current
    var linkFailed by remember { mutableStateOf(false) }
    val openUrl: (String) -> Unit = { url ->
        linkFailed = !isSafeMarkdownUrl(url) ||
            runCatching { if (onOpenUrl == null) uri.openUri(url) else onOpenUrl(url) }.isFailure
    }
    var sourceRow by remember { mutableStateOf<Int?>(null) }
    sourceRow?.let { row ->
        val steps = turns.getOrNull(row)?.toolSteps.orEmpty()
        val sources = remember(steps) { collectChatSources(steps) }
        if (sources.isEmpty()) {
            LaunchedEffect(row) { sourceRow = null }
        } else {
            ChatSourcesSheet(sources, openUrl) { sourceRow = null }
        }
    }
    val selection = remember { ChatSelection() }
    val follow = rememberChatFollow(
        messages, conversationKey, stream = null, activeTask = if (busy) turns.lastOrNull() else null,
        readingOverview = video?.overview != null && turns.isEmpty()
    )
    fun start(action: () -> Unit) {
        if (disabled) return
        selection.exit()
        follow.resume()
        action()
    }
    fun retry(index: Int) = start { onRetry(index) }
    val questions = if (video == null) emptyList() else videoQuestions(
        ready = !disabled && (!draft.hasPayload || video.sampleLanguage != null && turns.isEmpty()),
        empty = turns.isEmpty(),
        automatic = video.autoQuestions,
        initial = video.initialQuestions,
        overview = video.overviewQuestions,
        reply = turns.lastOrNull()?.takeUnless { it.stopped }?.suggestions.orEmpty()
    )
    val keyboardQuestions = questions.isNotEmpty() && WindowInsets.ime.getBottom(LocalDensity.current) > 0
    fun sendQuestion(text: String) = start { video?.onAsk?.invoke(text) }
    val composer = rememberChatComposer(
        draft = draft,
        onDraftChange = {
            voice?.clearNotices()
            onDraft(it)
        },
        voice = voice,
        ready = !blocked && unconfigured == null,
        busy = busy,
        followUps = followUps,
        beforeSend = {
            selection.exit()
            follow.resume()
        },
        onSend = { onSubmit(draft.text) }
    )

    // 进行中的最后一轮可追加连续提问，正文逐帧更新时沿用原有行与键。
    val rows = remember(turns, turns.size, turns.lastOrNull()?.followUpQuestions?.size) {
        buildList {
            turns.forEachIndexed { index, turn ->
                for (question in 0..turn.followUpQuestions.size) add(MessageRow(index, question))
                add(MessageRow(index, null))
            }
        }
    }

    Column(
        modifier.fillMaxSize().testTag("reader_chat_panel").then(selection.dismissOnOutsideTap())
    ) {
        if (video != null) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin).padding(horizontal = BiliScriptTheme.pageGutter),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    video.trackLabel, Modifier.weight(1f), style = BiliScriptTheme.typography.listTitle,
                    color = colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                if (composerAction != null) video.SelectedTime(Modifier.padding(start = BiliScriptSpacing.detail))
                video.headerAction?.invoke()
                BiliStatusDot(
                    when {
                        busy -> "接收中…"
                        video.sampleLanguage != null -> "离线样本"
                        else -> "${turns.size} 轮"
                    },
                    tone = if (busy) BiliStatusTone.ACCENT else BiliStatusTone.NEUTRAL,
                    modifier = Modifier.testTag("state")
                )
            }
        }
        ChatMessages(messages, follow, turns.isNotEmpty(), Modifier.weight(1f)) {
            video?.overview?.let { overview ->
                item(key = "video_overview") {
                    overview()
                    if (turns.isEmpty() && questions.isNotEmpty() && !keyboardQuestions) {
                        ChatQuickPromptsColumn(questions, ::sendQuestion)
                    }
                }
            }
            if (empty && video == null) {
                item(key = "chat_empty") { GeneralChatEmpty(unconfigured = unconfigured) }
            } else if (empty && unconfigured != null) {
                item(key = "chat_empty") {
                    Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) { unconfigured() }
                }
            }
            if (turns.isEmpty() && video?.sampleLanguage != null && unconfigured == null) {
                item(key = "examples") {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliSecondaryButton(
                            "查找 AI", { start { video.onAsk("查找 AI") } },
                            Modifier.testTag("example"), enabled = !disabled
                        )
                        val example = if (video.sampleLanguage == "zh") "幻觉" else "hallucination"
                        BiliSecondaryButton(
                            "查找 $example", { start { video.onAsk(example) } },
                            Modifier.testTag("topic"), enabled = !disabled
                        )
                    }
                }
            }
            // 问题和回答分别计量，长回答增量到达时无需重新布局提问。
            items(count = rows.size, key = { rows[it].id }, contentType = { rows[it].question == null }) { row ->
                val item = rows[row]
                val i = item.turn
                val question = item.question
                val id = item.id
                val turn = turns[i]
                if (question != null) {
                    ChatUserMessageView(
                        id = id,
                        displayText = if (question == 0) turn.question else turn.followUpQuestions[question - 1],
                        quote = if (question == 0) turn.quote else null,
                        busy = disabled,
                        sendOnEnter = sendOnEnter,
                        onEditAndResend = if (question == 0) {
                            { text -> start { onEdit(i, text) } }
                        } else onEditFollowUp?.let { edit ->
                            { text -> start { edit(i, question, text) } }
                        },
                        attachments = if (question != 0 || turn.images.isEmpty() && turn.attachments.isEmpty()) null
                        else { maxWidth ->
                            ChatUserAttachments(id, turn.images, turn.attachments, maxWidth, preview)
                        },
                        onRequestFullSheet = {}
                    )
                } else {
                    val streaming = busy && i == turns.lastIndex
                    ChatAssistantMessageView(
                        id = id,
                        message = turn,
                        isStreaming = streaming,
                        notice = turn.notice,
                        processStartedAtMs = turn.processStartedAtMs,
                        busy = disabled,
                        videoTitle = video?.title.orEmpty(),
                        onJumpToTime = { video?.onJump?.invoke(it) },
                        onOpenUrl = openUrl,
                        onShowSources = { sourceRow = i },
                        onRegenerate = { retry(i) },
                        onQuoteSelection = { onDraft(draft.copy(quote = it)) },
                        isReading = activeSpeechId == id,
                        onToggleRead = onRead?.let { read -> { read(id, speechTextFromMarkdown(turn.answer)) } },
                        onReadSelection = onRead?.let { read -> { text -> read(id, text) } },
                        selectionActive = selection.id == id,
                        onEnterSelection = { selection.enter(id) },
                        onExitSelection = { selection.exit(id) },
                        onSelectionBoundsChanged = { selection.update(id, it) },
                        isVideoContext = video != null,
                        diagramSeekLimit = video?.diagramSeekLimit,
                        autoReadMenu = autoReadMenu,
                        bodyTag = id
                    )
                    if (turn.stopped) {
                        BiliSecondaryButton("重试", { retry(i) }, Modifier.testTag("retry-$i"), enabled = !disabled)
                    }
                }
            }
            if ((turns.isNotEmpty() || video?.overview == null) && questions.isNotEmpty() && !keyboardQuestions) {
                item(key = "chat_questions") { ChatQuickPromptsColumn(questions, ::sendQuestion) }
            }
        }
        if (keyboardQuestions) {
            ChatQuickPromptsRow(
                questions, ::sendQuestion,
                Modifier.padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
            )
        }
        ChatError(voice?.warning ?: error ?: if (linkFailed) "无法打开链接，请检查地址。" else null)
        followUps?.let { ChatFollowUpList(it) }
        if (unconfigured != null) {
            if (!empty) unconfigured()
            return@Column
        }
        ChatComposerBar(
            state = composer,
            placeholder = when {
                video == null -> "输入问题"
                video.sampleLanguage != null -> "输入字幕关键词"
                else -> "问问这个视频"
            },
            sendOnEnter = sendOnEnter,
            onStop = if (busy || compaction?.compacting == true) onStop else null,
            attachments = attachmentActions,
            preview = preview,
            compaction = compaction,
            autoReadMenu = autoReadMenu,
            modelMenu = composerAction,
            timeLabel = video?.let { { it.SelectedTime(Modifier.fillMaxWidth()) } },
            contextAction = if (video != null && (video.onQuoteContext != null || video.sampleLanguage != null)) {
                { compact ->
                    val onContext = video.onQuoteContext ?: {
                        val time = formatTimestampSeconds(video.selectedSeconds)
                        start { video.onAsk("查看 $time 附近的字幕") }
                    }
                    ContextButton(
                        label = if (video.onQuoteContext != null) "引用字幕" else "查看上下文",
                        onClick = onContext, enabled = !disabled, withModel = composerAction != null, compact = compact
                    )
                }
            } else null,
            inputTag = "question", sendTag = "send", stopTag = "stop"
        )
    }
}

@Composable
private fun ContextButton(
    label: String, onClick: () -> Unit, enabled: Boolean, withModel: Boolean, compact: Boolean
) {
    val action = Modifier.testTag("context").heightIn(min = BiliScriptTouchMin)
    if (!withModel && !compact) {
        BiliSecondaryButton(label, onClick, action, enabled = enabled, minHeight = BiliScriptTouchMin)
    } else if (compact) {
        BiliTouchIconButton(
            onClick = onClick, contentDescription = label, modifier = action,
            enabled = enabled, tint = BiliScriptTheme.colors.textSecondary
        ) {
            Icon(ReaderIcons.subtitles, contentDescription = null, modifier = Modifier.size(20.dp))
        }
    } else {
        TextButton(
            onClick = onClick, modifier = action, enabled = enabled,
            contentPadding = PaddingValues(horizontal = BiliScriptSpacing.detail)
        ) {
            Text(label, style = MaterialTheme.typography.labelMedium)
        }
    }
}
