package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.mobile.markdown.isSafeMarkdownUrl
import com.biliscript.mobile.reader.formatTimestampSeconds
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.rememberBoundTextFieldState
import com.biliscript.mobile.theme.tabularNumberStyle

@Immutable
internal data class MobileChatTurn(
    val question: String,
    val seconds: Double,
    val answer: String = "",
    override val stopped: Boolean = false,
    override val thinking: String? = null,
    override val toolSteps: List<ChatToolStep> = emptyList(),
    override val processElapsedMs: Long? = null,
    val quote: ChatQuoteAttachment? = null,
    val notice: String? = null,
    val processStartedAtMs: Long? = null
) : ChatReply, ChatProgress {
    override val content get() = answer
    override val partialText get() = answer
    override val partialThinking get() = thinking.orEmpty()
    override val partialToolSteps get() = toolSteps
}

@Composable
internal fun MobileChat(
    turns: List<MobileChatTurn>,
    busy: Boolean,
    draft: String,
    error: String?,
    selectedSeconds: Double,
    language: String,
    onDraft: (String) -> Unit,
    quote: ChatQuoteAttachment?,
    onQuoteChange: (ChatQuoteAttachment?) -> Unit,
    onAsk: (String) -> Unit,
    onSubmit: (String) -> Unit,
    onEdit: (Int, String) -> Unit,
    onStop: () -> Unit,
    onRetry: (Int) -> Unit,
    onJump: (Double) -> Unit,
    modifier: Modifier = Modifier,
    title: String = "",
    trackLabel: String = language,
    sample: Boolean = false,
    blocked: Boolean = false,
    listState: LazyListState = rememberLazyListState(),
    overview: (@Composable () -> Unit)? = null,
    unconfigured: (@Composable () -> Unit)? = null,
    headerAction: (@Composable () -> Unit)? = null,
    activeSpeechId: String? = null,
    onRead: ((String, String) -> Unit)? = null,
    onOpenUrl: ((String) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val time = formatTimestampSeconds(selectedSeconds)
    val disabled = busy || blocked || unconfigured != null
    val uri = LocalUriHandler.current
    var linkFailed by remember { mutableStateOf(false) }
    val openUrl: (String) -> Unit = { url ->
        linkFailed = !isSafeMarkdownUrl(url) ||
            runCatching { if (onOpenUrl == null) uri.openUri(url) else onOpenUrl(url) }.isFailure
    }
    var sources by remember { mutableStateOf<List<ChatSearchSourceItem>?>(null) }
    sources?.let { ChatSourcesSheet(it, openUrl) { sources = null } }
    var selecting by remember { mutableStateOf<Int?>(null) }
    val editor = rememberBoundTextFieldState(draft, onDraft)
    val follow = rememberChatFollow(
        listState, language, stream = null, activeTask = if (busy) turns.lastOrNull() else null,
        readingOverview = turns.isEmpty()
    )
    fun start(action: () -> Unit) {
        if (disabled) return
        selecting = null
        follow.resume()
        action()
    }
    fun ask(text: String) = start { onAsk(text) }
    fun retry(index: Int) = start { onRetry(index) }
    fun submit() {
        val text = editor.text.toString()
        if (text.isBlank() && quote == null) return
        start { onSubmit(text) }
    }

    Column(modifier.fillMaxSize().testTag("reader_chat_panel")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin).padding(horizontal = BiliScriptTheme.pageGutter),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                trackLabel, Modifier.weight(1f), style = BiliScriptTheme.typography.listTitle,
                color = colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
            headerAction?.invoke()
            BiliStatusDot(
                when {
                    busy -> "接收中…"
                    sample -> "离线样本"
                    else -> "${turns.size} 轮"
                },
                tone = if (busy) BiliStatusTone.ACCENT else BiliStatusTone.NEUTRAL,
                modifier = Modifier.testTag("state")
            )
        }
        ChatMessages(listState, follow, turns.isNotEmpty(), Modifier.weight(1f)) {
            if (overview != null) item(key = "video_overview") { overview() }
            if (turns.isEmpty() && sample) {
                item(key = "examples") {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliSecondaryButton("查找 AI", { ask("查找 AI") }, Modifier.testTag("example"), enabled = !disabled)
                        val example = if (language == "zh") "幻觉" else "hallucination"
                        BiliSecondaryButton("查找 $example", { ask(example) }, Modifier.testTag("topic"), enabled = !disabled)
                    }
                }
            }
            // 问题和回答分别计量，长回答增量到达时无需重新布局提问。
            items(count = turns.size * 2, key = { it }, contentType = { it % 2 }) { row ->
                val i = row / 2
                val turn = turns[i]
                if (row % 2 == 0) {
                    ChatUserMessageView(
                        id = "question-$i",
                        displayText = turn.question,
                        quote = turn.quote,
                        busy = disabled,
                        sendOnEnter = true,
                        onEditAndResend = { text -> start { onEdit(i, text) } },
                        onRequestFullSheet = {}
                    )
                } else {
                    val id = "answer-$i"
                    val streaming = busy && i == turns.lastIndex
                    ChatAssistantMessageView(
                        id = id,
                        message = turn,
                        isStreaming = streaming,
                        notice = turn.notice,
                        processStartedAtMs = turn.processStartedAtMs,
                        busy = disabled,
                        videoTitle = title,
                        onJumpToTime = onJump,
                        onOpenUrl = openUrl,
                        onShowSources = { sources = it },
                        onRegenerate = { retry(i) },
                        onQuoteSelection = onQuoteChange,
                        isReading = activeSpeechId == id,
                        onToggleRead = onRead?.let { read -> { read(id, stripMarkdownToPlainText(turn.answer)) } },
                        onReadSelection = onRead?.let { read -> { text -> read(id, text) } },
                        selectionActive = selecting == i,
                        onEnterSelection = { selecting = i },
                        onExitSelection = { if (selecting == i) selecting = null },
                        onSelectionBoundsChanged = {},
                        isVideoContext = true,
                        diagramSeekLimit = null,
                        bodyTag = id
                    )
                    if (turn.stopped) {
                        BiliSecondaryButton("重试", { retry(i) }, Modifier.testTag("retry-$i"), enabled = !disabled)
                    }
                }
            }
        }
        ChatError(error ?: if (linkFailed) "无法打开链接，请检查地址。" else null)
        if (unconfigured != null) {
            unconfigured()
            return@Column
        }
        ChatComposerCard {
            if (quote != null) {
                ChatQuoteCapsule(
                    quote = quote,
                    onDismiss = { onQuoteChange(null) },
                    modifier = Modifier.padding(horizontal = BiliScriptSpacing.detail).testTag("reader_chat_quote_banner")
                )
            }
            val sendKeys = chatSendKeys(true, ::submit)
            ChatEditor(
                editor = editor,
                placeholderText = if (sample) "输入字幕关键词" else "问问这个视频",
                sendKeys = sendKeys,
                modifier = Modifier.fillMaxWidth().heightIn(min = BiliScriptTouchMin)
                    .padding(horizontal = BiliScriptSpacing.detail).then(sendKeys.modifier).testTag("question")
            )
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    "已选 $time", Modifier.weight(1f).testTag("selected"),
                    style = tabularNumberStyle(BiliScriptTheme.typography.listMetadata), color = colors.textSecondary
                )
                BiliSecondaryButton(
                    "查看上下文", { ask("查看 $time 附近的字幕") },
                    Modifier.testTag("context"), enabled = !disabled, minHeight = BiliScriptTouchMin
                )
                ChatSendControls(
                    hasPayload = (editor.text.isNotBlank() || quote != null) && !blocked,
                    busy = busy,
                    onStop = if (busy) onStop else null,
                    onSend = { submit() },
                    sendTag = "send",
                    stopTag = "stop"
                )
            }
        }
    }
}
