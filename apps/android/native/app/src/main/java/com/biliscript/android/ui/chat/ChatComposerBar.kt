package com.biliscript.android.ui.chat

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ChatAttachmentActions
import com.biliscript.mobile.chat.ChatAttachmentPreview
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatComposerBar
import com.biliscript.mobile.chat.ChatComposerState
import com.biliscript.mobile.chat.ChatModelMenu
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderIcons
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
    val compactReader = LocalCompactVideoReader.current
    val sheetActions = input.contactSheetActions
    val extraMenuItems: (@Composable () -> Unit)? = if (compactReader || sheetActions != null) {
        {
            if (sheetActions != null) {
                ContactSheetMenuItems(
                    actions = sheetActions,
                    busy = !state.enabled || sheetActions.generatingMode != null
                )
            }
            if (compactReader) {
                AutoReadMenuItem()
            }
        }
    } else null
    ChatComposerBar(
        state = state,
        placeholder = if (input.isVideoContext) "问问这个视频" else "提问或粘贴 B 站链接",
        sendOnEnter = input.sendOnEnter,
        onStop = activeTaskRequestId?.let { id -> { input.onCancelTask(id) } },
        attachments = attachments,
        preview = preview,
        compaction = compaction,
        autoReadMenu = extraMenuItems,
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

@Composable
private fun ContactSheetMenuItems(
    actions: ContactSheetActions,
    busy: Boolean
) {
    val colors = BiliScriptTheme.colors
    val generate = actions.onGenerateSheet
    val merge = actions.onMergeDraftImages?.takeIf { actions.canMergeDraftImages }
    if (generate == null && merge == null) return
    HorizontalDivider(color = colors.border)
    if (generate != null) {
        val items = listOf(
            Triple(ContactSheetMode.STORYBOARD, "视频分镜拼图", "chat_contact_sheet_storyboard"),
            Triple(ContactSheetMode.SLIDES, "板书/PPT 去重拼图", "chat_contact_sheet_slides"),
            Triple(ContactSheetMode.PEAKS, "高能弹幕拼图", "chat_contact_sheet_peaks")
        )
        items.forEach { (mode, label, tag) ->
            val loading = actions.generatingMode == mode
            val icon = when (mode) {
                ContactSheetMode.STORYBOARD -> ReaderIcons.gridView
                ContactSheetMode.SLIDES -> ReaderIcons.apps
                ContactSheetMode.PEAKS -> ReaderIcons.autoAwesome
            }
            DropdownMenuItem(
                leadingIcon = {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = if (loading) colors.accent else colors.textSecondary,
                        modifier = Modifier.size(18.dp)
                    )
                },
                text = {
                    Text(
                        text = if (loading) "$label（生成中…）" else label,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textPrimary
                    )
                },
                enabled = !busy,
                onClick = { generate(mode) },
                modifier = Modifier.testTag(tag)
            )
        }
    }
    if (merge != null) {
        DropdownMenuItem(
            leadingIcon = {
                Icon(
                    imageVector = ReaderIcons.gridView,
                    contentDescription = null,
                    tint = colors.textSecondary,
                    modifier = Modifier.size(18.dp)
                )
            },
            text = {
                Text(
                    text = "合并已选图片为拼图",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textPrimary
                )
            },
            enabled = !busy,
            onClick = merge,
            modifier = Modifier.testTag("chat_contact_sheet_merge")
        )
    }
}
