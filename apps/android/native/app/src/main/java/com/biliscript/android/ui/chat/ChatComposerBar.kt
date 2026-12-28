package com.biliscript.android.ui.chat

import com.biliscript.mobile.chat.chatSendKeys
import com.biliscript.mobile.chat.ChatAttachmentActions
import com.biliscript.mobile.chat.ChatAttachmentPreview
import com.biliscript.mobile.chat.ChatComposerAttachments
import com.biliscript.mobile.chat.ChatToolsMenu
import com.biliscript.mobile.chat.ChatComposerCard
import com.biliscript.mobile.chat.ChatModelMenu
import com.biliscript.mobile.chat.ChatCompactionActions
import com.biliscript.mobile.chat.ChatCompactionStatus
import com.biliscript.mobile.chat.ChatEditor
import com.biliscript.mobile.chat.ChatSendControls
import com.biliscript.mobile.chat.ChatQuoteCapsule
import android.view.KeyEvent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import kotlinx.coroutines.launch

@Immutable
internal data class ChatComposerDraft(
    val text: String = "",
    val quote: ChatQuoteAttachment? = null,
    val images: List<ChatImageAttachment> = emptyList(),
    val attachments: List<ChatTextAttachment> = emptyList(),
    val overrideProviderId: String? = null,
    val overrideModel: String? = null
) {
    fun cleared() = copy(text = "", quote = null, images = emptyList(), attachments = emptyList())

    val hasPayload: Boolean
        get() = text.isNotBlank() ||
            quote != null ||
            images.isNotEmpty() ||
            attachments.isNotEmpty()
}

@Composable
internal fun ChatComposerBar(
    voice: ChatDictation?,
    imeVisible: Boolean,
    editor: TextFieldState,
    steerByDefault: Boolean?,
    attachmentLoader: TextAttachmentLoader?,
    draft: ChatComposerDraft,
    sendOnEnter: Boolean,
    onDraftChange: (ChatComposerDraft) -> Unit,
    busy: Boolean,
    activeTaskRequestId: String?,
    modelPicker: ChatModelPicker,
    onThinkingLevelChange: (String) -> Unit,
    onSend: (steer: Boolean?) -> Unit,
    onCancelTask: (String) -> Unit,
    onAttachmentError: (String) -> Unit,
    attachmentPreview: ChatAttachmentPreview,
    onRequestFullSheet: () -> Unit,
    compactionTarget: ChatCompactionTarget? = null,
    modifier: Modifier = Modifier,
    autoFocus: Boolean = false,
    isVideoContext: Boolean = true,
    onModelSelect: ((ChatModelChoice) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val showFollowUps = steerByDefault != null && draft.hasPayload
    val compactReader = LocalCompactVideoReader.current
    val scope = rememberCoroutineScope()
    val focusRequester = remember { FocusRequester() }
    val haptic = LocalHapticFeedback.current
    val keyboard = LocalSoftwareKeyboardController.current
    var autoFocusConsumed by remember { mutableStateOf(false) }

    LaunchedEffect(autoFocus) {
        if (autoFocus && !autoFocusConsumed) {
            autoFocusConsumed = true
            if (focusRequester.requestFocus()) keyboard?.show()
        }
    }

    val activeModelChoice = modelPicker.active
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
    ChatComposerCard(modifier) {
        if (compactingWith != null) ChatCompactionStatus()
        if (draft.quote != null) {
            ChatQuoteCapsule(
                quote = draft.quote,
                onDismiss = { onDraftChange(draft.copy(quote = null)) },
                modifier = Modifier
                    .padding(horizontal = BiliScriptSpacing.detail)
                    .testTag("reader_chat_quote_banner")
            )
        }

        ChatComposerAttachments(attachments, attachmentPreview)

        val empty = editor.text.isEmpty()
        val dictating = voice?.active == true
        val holdEnabled = voice != null && empty && !imeVisible
        val placeholderText = when {
            voice?.promptAgain == true && imeVisible -> "请再次点麦克风说话"
            voice?.promptAgain == true -> "请再次按住输入框说话"
            holdEnabled -> "可按住 转文字"
            isVideoContext -> "问问这个视频"
            else -> "输入问题"
        }
        fun startByTap() {
            voice?.start(byTap = true) { haptic.performHapticFeedback(HapticFeedbackType.Confirm) }
        }

        val sendKeys = chatSendKeys(sendOnEnter) { onSend(steerByDefault) }
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
            // 保留同一个编辑器和输入连接，点按录音时键盘才不会收起。
            Row(
                modifier = if (dictating) Modifier.alpha(0f).clearAndSetSemantics {} else Modifier,
                verticalAlignment = Alignment.CenterVertically
            ) {
                ChatEditor(
                    editor = editor,
                    placeholderText = placeholderText,
                    sendKeys = sendKeys,
                    dictating = dictating,
                    inputTransformation = InputTransformation {
                        if (voice?.active == true) revertAllChanges()
                    },
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = BiliScriptTouchMin)
                        .padding(horizontal = BiliScriptSpacing.detail)
                        .focusRequester(focusRequester)
                        .onPreviewKeyEvent {
                            val key = it.nativeKeyEvent
                            if (!showFollowUps ||
                                (key.keyCode != KeyEvent.KEYCODE_ENTER && key.keyCode != KeyEvent.KEYCODE_NUMPAD_ENTER) ||
                                !(key.hasModifiers(KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON) ||
                                    key.hasModifiers(KeyEvent.META_META_ON or KeyEvent.META_SHIFT_ON))
                            ) return@onPreviewKeyEvent false
                            if (key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) {
                                onSend(!steerByDefault)
                            }
                            true
                        }
                        .then(sendKeys.modifier)
                        .onFocusChanged { state ->
                            if (state.isFocused && !autoFocus) onRequestFullSheet()
                        }
                        .semantics {
                            if (holdEnabled) {
                                customActions = listOf(CustomAccessibilityAction("开始录音") {
                                    startByTap()
                                    true
                                })
                            }
                        }
                        .testTag("reader_chat_input"),
                )
                if (voice != null && empty && imeVisible && !dictating) {
                    BiliTouchIconButton(
                        contentDescription = "开始录音",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("chat_dictation_toggle"),
                        onClick = ::startByTap
                    ) {
                        Icon(painterResource(R.drawable.ms_mic), contentDescription = null, modifier = Modifier.size(21.dp))
                    }
                }
            }
            if (voice != null && (holdEnabled || dictating)) {
                Box(Modifier.matchParentSize().dictationGestures(voice, haptic) {
                    focusRequester.requestFocus()
                    keyboard?.show()
                })
                if (dictating) DictationControls(voice)
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            ChatToolsMenu(
                actions = attachments,
                busy = busy,
                compaction = compaction,
                enabled = !busy || compactReader
            ) {
                if (compactReader) AutoReadMenuItem()
            }

            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = if (compactReader) Alignment.CenterStart else Alignment.CenterEnd
            ) {
                ChatModelMenu(
                    picker = modelPicker,
                    busy = busy,
                    onModelSelect = onModelSelect ?: { choice ->
                        onDraftChange(draft.copy(overrideProviderId = choice.providerId, overrideModel = choice.model))
                    },
                    onThinkingLevelChange = onThinkingLevelChange,
                    showFollowUps = showFollowUps
                )
            }

            ChatSendControls(
                hasPayload = draft.hasPayload,
                busy = busy,
                onStop = activeTaskRequestId?.let { id -> { onCancelTask(id) } },
                steerByDefault = steerByDefault,
                onSend = onSend,
                stopTag = if (showFollowUps) "reader_chat_stop" else "reader_chat_send"
            )
        }
    }
}
