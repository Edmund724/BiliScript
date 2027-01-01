package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatCostGuardDialog
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost

@Composable
internal fun GeneralConversations.ChatPanel(
    onModels: () -> Unit, sendAnki: suspend (ReaderFile, AnkiAction) -> Unit
) {
    val chat = current
    reader.ConfirmCost()
    val setup: (@Composable () -> Unit)? = if (reader.configured) null else {
        { AiSetupPrompt(onOpenSettings = onModels, actionModifier = Modifier.testTag("setup-chat")) }
    }
    CompositionLocalProvider(LocalWidgetHost provides rememberReaderWidgets(reader, sendAnki)) {
        chat.ConversationPanel(chat.entryId, onModels, setup, changing, error, ::submit)
    }
}

@Composable
internal fun Reader.ConfirmCost() {
    val prompt by costPrompt.collectAsState()
    prompt?.let { cost ->
        ChatCostGuardDialog(
            message = cost.message,
            onConfirm = { cost.decision.complete(true) },
            onDismiss = { cost.decision.complete(false) }
        )
    }
}

@Composable
internal fun ConversationState.ConversationPanel(
    key: String, onModels: (() -> Unit)?, setup: (@Composable () -> Unit)?,
    blocked: Boolean, notice: String?, send: (String) -> Unit,
    video: VideoChatContext? = null,
    menu: (@Composable () -> Unit)? = LocalSpeech.current?.autoReadMenu()
) {
    val speech = LocalSpeech.current
    val voice = dictation(speech)
    AutoReadReplies(speech, completedReplies, voice)
    DisposableEffect(speech, this) {
        onDispose { if (video == null || speech?.active != "quote") speech?.stop() }
    }
    MobileChat(
        turns = turns,
        libraryAvailable = !reader.sample,
        busy = busy,
        draft = input,
        error = notice ?: attachmentError ?: error,
        conversationKey = key,
        onDraft = { input = it },
        onSubmit = send,
        onEdit = { row, text -> resend(row, text) },
        onStop = ::stop,
        onRetry = { row ->
            speech?.stop()
            resend(row)
        },
        video = video,
        sendOnEnter = reader.chatSettings.chatSendOnEnter,
        followUps = followUps(video?.selectedSeconds ?: 0.0),
        onEditFollowUp = ::editFollowUp,
        blocked = blocked || selectingAttachments || compacting,
        compaction = compaction(LocalReaderNotice.current),
        attachmentActions = attachmentActions(),
        imageDecoder = LocalAttachmentPicker.current?.decode,
        listState = scroll,
        unconfigured = setup,
        voice = voice,
        autoReadMenu = menu,
        activeSpeechId = speech?.active,
        onRead = speech?.let { it::toggle },
        composerAction = reader.modelAction(onModels, generating || blocked || voice?.active == true)
    )
}
