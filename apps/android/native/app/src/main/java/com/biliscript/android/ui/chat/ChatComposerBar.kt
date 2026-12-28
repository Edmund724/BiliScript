package com.biliscript.android.ui.chat

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import com.biliscript.mobile.chat.ChatAttachmentActions
import com.biliscript.mobile.chat.ChatAttachmentPreview
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatComposerBar
import com.biliscript.mobile.chat.ChatComposerState
import com.biliscript.mobile.chat.ChatModelMenu
import com.biliscript.mobile.reader.LocalCompactVideoReader
import kotlinx.coroutines.launch

internal typealias ChatComposerDraft = com.biliscript.mobile.chat.ChatComposerDraft

@Composable
internal fun AndroidChatComposer(
    input: ChatPanelInput,
    state: ChatComposerState,
    imeVisible: Boolean,
    preview: ChatAttachmentPreview,
    compactionTarget: ChatCompactionTarget?,
    onAttachmentError: (String) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val draft = state.draft
    val onDraftChange = state.change
    val attachmentLoader = input.attachmentLoader
    val activeTaskRequestId = input.activeChatTask?.requestId ?: input.transcription?.requestId
    val activeModelChoice = input.modelPicker.active
    var compactingWith by remember(compactionTarget) { mutableStateOf<ChatModelChoice?>(null) }
    val compaction = compactionTarget?.let { target ->
        ChatCompactionActions(
            compacting = compactingWith != null,
            available = { activeTaskRequestId == null && activeModelChoice != null && target.available() },
            onCompact = { compactingWith = activeModelChoice }
        )
    }
    LaunchedEffect(compactionTarget, compactingWith) {
        val choice = compactingWith ?: return@LaunchedEffect
        val message = compactionTarget?.compact(choice) ?: return@LaunchedEffect
        compactingWith = null
        Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
    }

    val imagePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(ImageWebpCompressor.IMAGE_MAX_COUNT)
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val result = ImageWebpCompressor.compressUris(context, uris, draft.images)
            if (result.added.isNotEmpty()) {
                onDraftChange(draft.copy(images = draft.images + result.added))
            }
            result.errorMessage?.let(onAttachmentError)
        }
    }

    val textFileLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val result = attachmentLoader?.loadFromUris(context, uris, draft.attachments) ?: return@launch
            if (result.added.isNotEmpty()) {
                onDraftChange(draft.copy(attachments = draft.attachments + result.added))
            }
            result.errorMessage?.let(onAttachmentError)
        }
    }

    val attachments = ChatAttachmentActions(
        images = draft.images,
        attachments = draft.attachments,
        onImagesChange = { onDraftChange(draft.copy(images = it)) },
        onAttachmentsChange = { onDraftChange(draft.copy(attachments = it)) },
        onPickImages = {
            imagePickerLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onPickFiles = { textFileLauncher.launch(arrayOf("text/*", "application/json", "application/xml", "*/*")) },
        maxFiles = attachmentLoader?.maxCount ?: 0
    )
    ChatComposerBar(
        state = state,
        placeholder = if (input.isVideoContext) "问问这个视频" else "输入问题",
        sendOnEnter = input.sendOnEnter,
        onStop = activeTaskRequestId?.let { id -> { input.onCancelTask(id) } },
        attachments = attachments,
        preview = preview,
        compaction = compaction,
        autoReadMenu = if (LocalCompactVideoReader.current) ({ AutoReadMenuItem() }) else null,
        modelMenu = {
            ChatModelMenu(
                picker = input.modelPicker,
                busy = !state.enabled,
                onModelSelect = input.onModelSelect ?: { choice ->
                    onDraftChange(draft.copy(overrideProviderId = choice.providerId, overrideModel = choice.model))
                },
                onThinkingLevelChange = input.onThinkingLevelChange
            )
        },
        imeVisible = imeVisible,
        autoFocus = input.autoFocusInput,
        onFocus = input.onRequestFullSheet
    )
}
