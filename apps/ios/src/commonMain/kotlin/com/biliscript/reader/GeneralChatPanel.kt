package com.biliscript.reader

import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatCostGuardDialog
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.widgets.AnkiAction
import com.biliscript.mobile.widgets.LocalWidgetHost

@Composable
internal fun GeneralConversations.ChatPanel(
    onModels: () -> Unit, sendAnki: suspend (ReaderFile, AnkiAction) -> Unit
) {
    val chat = current
    val speech = LocalSpeech.current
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
            error = error ?: chat.error,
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
            blocked = changing,
            listState = chat.scroll,
            unconfigured = setup,
            activeSpeechId = speech?.active,
            onRead = speech?.let { it::toggle },
            composerAction = {
                if (!reader.sample) {
                    BiliTouchIconButton(
                        onClick = onModels, contentDescription = "模型",
                        modifier = Modifier.testTag("model-settings")
                    ) { Icon(ReaderIcons.autoAwesome, contentDescription = null) }
                }
            }
        )
    }
}
