package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.rememberBoundTextFieldState

internal class ChatComposerState(
    val draft: ChatComposerDraft,
    val change: (ChatComposerDraft) -> Unit,
    val editor: TextFieldState,
    val voice: ChatDictation?,
    val enabled: Boolean,
    val steerByDefault: Boolean?,
    val send: (Boolean?) -> Unit
)

@Composable
internal fun rememberChatComposer(
    draft: ChatComposerDraft,
    onDraftChange: (ChatComposerDraft) -> Unit,
    voice: ChatDictation?,
    ready: Boolean,
    busy: Boolean,
    isVideoContext: Boolean,
    followUps: ChatFollowUpActions<*>?,
    beforeSend: () -> Unit,
    onSend: () -> Unit
): ChatComposerState {
    val available = ready && voice?.active != true
    val queue = followUps?.takeIf { available && busy && (isVideoContext || !draft.isGeneralNewChatCommand()) }
    val enabled = available && (!busy || queue != null)
    val editor = rememberBoundTextFieldState(draft.text) { onDraftChange(draft.copy(text = it)) }
    val send = rememberChatSubmit(editor, draft.text, draft.hasPayload, enabled) { steer ->
        beforeSend()
        if (steer == null) onSend() else queue?.submit(steer)
    }
    return ChatComposerState(draft, onDraftChange, editor, voice, enabled, queue?.steerByDefault, send)
}

@Composable
internal fun ChatComposerBar(
    state: ChatComposerState,
    placeholder: String,
    sendOnEnter: Boolean,
    onStop: (() -> Unit)?,
    attachments: ChatAttachmentActions?,
    preview: ChatAttachmentPreview,
    compaction: ChatCompactionActions?,
    autoReadMenu: (@Composable () -> Unit)?,
    modelMenu: (@Composable () -> Unit)?,
    timeLabel: (@Composable () -> Unit)? = null,
    contextAction: (@Composable (compact: Boolean) -> Unit)? = null,
    imeVisible: Boolean = WindowInsets.ime.getBottom(LocalDensity.current) > 0,
    autoFocus: Boolean = false,
    onFocus: () -> Unit = {},
    inputTag: String = "reader_chat_input",
    sendTag: String = "reader_chat_send",
    stopTag: String? = null
) {
    val draft = state.draft
    val showFollowUps = state.steerByDefault != null && draft.hasPayload
    val compactReader = LocalCompactVideoReader.current
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var autoFocusConsumed by remember { mutableStateOf(false) }
    LaunchedEffect(autoFocus) {
        if (autoFocus && !autoFocusConsumed) {
            autoFocusConsumed = true
            if (focusRequester.requestFocus()) keyboard?.show()
        }
    }

    ChatComposerCard {
        if (compaction?.compacting == true) ChatCompactionStatus()
        draft.quote?.let { quote ->
            ChatQuoteCapsule(
                quote = quote,
                onDismiss = { state.change(draft.copy(quote = null)) },
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.detail).testTag("reader_chat_quote_banner")
            )
        }
        if (attachments != null) ChatComposerAttachments(attachments, preview)

        val keys = chatComposerSendKeys(sendOnEnter, state.steerByDefault, draft.hasPayload, state.send)
        ChatComposerEditor(
            editor = state.editor,
            placeholder = placeholder,
            sendKeys = keys,
            voice = state.voice,
            inputTag = inputTag,
            focusRequester = focusRequester,
            imeVisible = imeVisible,
            editorModifier = keys.modifier.onFocusChanged { if (it.isFocused && !autoFocus) onFocus() }
        )

        val tools = attachments?.canPick == true || compaction != null || autoReadMenu != null
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val compact = contextAction != null && maxWidth < BiliScriptTouchMin * 7
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = if (compact) Arrangement.Start else Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                if (tools) {
                    ChatToolsMenu(
                        actions = attachments, busy = !state.enabled, compaction = compaction,
                        enabled = state.enabled || (compactReader && autoReadMenu != null), extraItems = autoReadMenu
                    )
                }
                Box(
                    Modifier.weight(1f),
                    contentAlignment = if (compactReader || modelMenu == null) Alignment.CenterStart else Alignment.CenterEnd
                ) {
                    CompositionLocalProvider(LocalChatFollowUpControls provides showFollowUps) {
                        if (modelMenu == null) timeLabel?.invoke() else modelMenu()
                    }
                }
                if (!showFollowUps) contextAction?.invoke(compact)
                ChatSendControls(
                    hasPayload = draft.hasPayload, busy = !state.enabled, onStop = onStop,
                    steerByDefault = state.steerByDefault, onSend = state.send, sendTag = sendTag,
                    stopTag = stopTag ?: if (showFollowUps) "reader_chat_stop" else sendTag
                )
            }
        }
    }
}
