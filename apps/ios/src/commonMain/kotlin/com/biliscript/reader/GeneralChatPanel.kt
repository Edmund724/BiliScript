package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatCostGuardDialog
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost

@Composable
internal fun GeneralConversations.ChatPanel(
    onModels: () -> Unit, sendAnki: suspend (ReaderFile, AnkiAction) -> Unit
) {
    val chat = current
    val speech = LocalSpeech.current
    val voice = chat.dictation(speech)
    AutoReadReplies(speech, chat.completedReplies, voice)
    DisposableEffect(speech, chat) { onDispose { speech?.stop() } }
    val prompt by reader.costPrompt.collectAsState()
    prompt?.let { cost ->
        ChatCostGuardDialog(
            message = cost.message,
            onConfirm = { cost.decision.complete(true) },
            onDismiss = { cost.decision.complete(false) }
        )
    }
    val setup: (@Composable () -> Unit)? = if (reader.configured) null else {
        { AiSetupPrompt(onOpenSettings = onModels, actionModifier = Modifier.testTag("setup-chat")) }
    }
    CompositionLocalProvider(LocalWidgetHost provides remember(reader, sendAnki) { ReaderWidgets(reader, sendAnki) }) {
        MobileChat(
            turns = chat.turns,
            busy = chat.busy,
            draft = chat.draft,
            error = error ?: chat.attachmentError ?: chat.error,
            conversationKey = chat.id,
            onDraft = { chat.draft = it },
            quote = chat.quote,
            onQuoteChange = { chat.quote = it },
            onSubmit = chat::ask,
            onEdit = { row, text -> chat.resend(row, text) },
            onStop = chat::stop,
            onRetry = { row ->
                speech?.stop()
                chat.resend(row)
            },
            sendOnEnter = reader.chatSettings.chatSendOnEnter,
            followUps = chat.followUps(),
            onEditFollowUp = chat::editFollowUp,
            blocked = changing || chat.selectingAttachments || chat.compacting,
            compaction = chat.compaction(LocalReaderNotice.current),
            attachmentActions = chat.attachmentActions(),
            imageDecoder = LocalAttachmentPicker.current?.decode,
            listState = chat.scroll,
            unconfigured = setup,
            voice = voice,
            autoReadMenu = speech?.autoReadMenu(),
            activeSpeechId = speech?.active,
            onRead = speech?.let { it::toggle },
            composerAction = reader.modelAction(onModels, chat.generating || changing || voice?.active == true)
        )
    }
}
