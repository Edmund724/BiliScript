package com.biliscript.reader

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.*
import kotlin.coroutines.resume

@Composable
internal fun AppleSettingsSheet(title: String, onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.widthIn(max = 560.dp).fillMaxSize(), color = BiliScriptTheme.colors.canvas) {
            val focus = LocalFocusManager.current
            val keyboard = LocalSoftwareKeyboardController.current
            val scroll = rememberScrollState()
            var editing by remember { mutableStateOf(false) }
            fun finishEditing() {
                focus.clearFocus()
                keyboard?.hide()
            }
            LaunchedEffect(scroll, keyboard) {
                scroll.interactionSource.interactions.collect {
                    if (it is DragInteraction.Start) finishEditing()
                }
            }
            Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                SettingsTopBar(title, onBack = onClose, backTestTag = "settings-back", trailing = {
                    if (editing) {
                        BiliTouchIconButton(
                            onClick = ::finishEditing, contentDescription = "收起键盘",
                            modifier = Modifier.testTag("model-dismiss-keyboard")
                        ) { Icon(ReaderIcons.keyboardArrowDown, contentDescription = null) }
                    }
                })
                Column(
                    modifier = Modifier.weight(1f).fillMaxWidth().biliVerticalScroll(scroll)
                        .onFocusChanged { editing = it.hasFocus }.focusGroup()
                        .padding(BiliScriptTheme.pageGutter),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group),
                    content = content
                )
            }
        }
    }
}

internal enum class ModelPurpose(val transcription: Boolean, val saveLabel: String) {
    CHAT(false, "保存并使用"),
    SPEECH(true, "保存语音模型"),
    TRANSCRIBE(true, "确认上传并转写")
}

@Composable
internal fun ModelSettings(
    vault: ModelVault, purpose: ModelPurpose, onSaved: (ChatModel?) -> Unit, onClose: () -> Unit
) {
    val transcription = purpose.transcription
    val saved = remember(vault) { vault.readModels() }
    var editing by remember(vault) {
        mutableStateOf(when {
            transcription -> saved?.selected ?: -1
            saved?.items?.isEmpty() == true -> -1
            else -> null
        })
    }
    var error by remember { mutableStateOf<String?>(null) }
    val colors = BiliScriptTheme.colors
    fun commit(success: Boolean, confirmed: ChatModel? = null) {
        if (success) onSaved(if (transcription) confirmed else vault.readModels()?.current)
        else error = "模型设置已更改或钥匙串不可用，请解锁设备并重新打开设置。"
    }
    val index = editing
    if (!transcription && saved != null && index != null) {
        AppleProviderDialog(saved, index, vault, onSaved) {
            if (saved.items.isEmpty()) onClose() else editing = null
        }
        return
    }
    AppleSettingsSheet(if (transcription) "语音转写" else "模型设置", onClose) {
        if (purpose == ModelPurpose.TRANSCRIBE) {
            Text("将分段上传当前分 P 的音频至以下语音识别服务，可能产生费用。密钥保存在本机钥匙串。",
                style = BiliScriptTheme.typography.supportingText, color = colors.textSecondary)
        }
        when {
            saved == null -> Text("无法读取钥匙串，请解锁设备后重试。", color = colors.danger)
            index != null -> TranscriptionForm(index, saved.items.getOrNull(index), vault, purpose, ::commit)
            else -> ModelAccounts(
                items = saved.items.map {
                    val title = if (it.name == it.providerName) it.name else it.providerName + " · " + it.name
                    ModelAccount(title, it.baseUrl, it.presetId, it.enabled)
                },
                selected = saved.selected,
                onSelect = { commit(vault.selectModel(it)) },
                onEdit = { editing = it },
                onAdd = { editing = -1 }
            )
        }
        error?.let { Text(it, color = colors.danger) }
    }
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
@Composable
private fun AppleProviderDialog(
    saved: SavedModels, index: Int, vault: ModelVault, onSaved: (ChatModel?) -> Unit, onClose: () -> Unit
) {
    var editor by remember { mutableStateOf<Pair<CoreReader, ModelCatalog>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        val thread = newSingleThreadContext("BiliScript-ProviderEditor")
        val source = PublicVideo()
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            editor = reader to reader.readModelCatalog()
            awaitCancellation()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法加载服务预设，请返回后重试。"
        } finally {
            source.close()
            try {
                withContext(NonCancellable) { reader.close() }
            } finally {
                thread.close()
            }
        }
    }

    val state = editor
    if (state == null) {
        AppleSettingsSheet("模型设置", onClose) {
            val message = error
            if (message != null) Text(message, color = BiliScriptTheme.colors.danger)
            else CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
        }
        return
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val uri = LocalUriHandler.current
        var editing by remember { mutableStateOf(false) }
        Box(
            Modifier.widthIn(max = 560.dp).fillMaxSize()
                .onFocusChanged { editing = it.hasFocus }.focusGroup()
        ) {
            AppleProviderForm(
                saved, index, state.second, vault, state.first, editing, onClose, onSaved,
                onOpenKeyPage = { address ->
                    address.startsWith("https://") && runCatching { uri.openUri(address) }.isSuccess
                },
                probe = { model, list, approved ->
                    suspendCancellableCoroutine { continuation ->
                        val active = ModelProbe(model, list, approved) { continuation.resume(it) }
                        continuation.invokeOnCancellation { active.cancel() }
                    }
                }
            )
        }
    }
}

@Composable
private fun TranscriptionForm(
    index: Int, current: ChatModel?, vault: ModelVault,
    purpose: ModelPurpose, commit: (Boolean, ChatModel?) -> Unit
) {
    var endpoint by remember { mutableStateOf(current?.baseUrl.orEmpty()) }
    var name by remember { mutableStateOf(current?.name ?: "whisper-1") }
    val secret = remember(endpoint) { TextFieldState() }
    var status by remember { mutableStateOf<String?>(null) }
    ModelAccountEditor(
        endpoint = endpoint,
        name = name,
        secret = secret,
        costGuard = null,
        savedEndpoint = current?.baseUrl,
        onEndpointChange = {
            endpoint = it
            status = null
        },
        onNameChange = {
            name = it
            status = null
        },
        onCostGuardChange = null,
        busy = false,
        status = status,
        models = emptyList(),
        onListModels = null,
        onTest = null,
        onStop = null,
        onDismissModels = null,
        onSave = {
            val draft = ModelInput(index, endpoint, name, secret.text.toString(), false)
            val model = vault.previewModel(draft)
            if (model?.name.isNullOrBlank()) status = "请填写 HTTPS 服务地址、模型名称和密钥。"
            else commit(vault.saveModel(draft), model)
        },
        onDelete = current?.let { { commit(vault.removeModel(index), null) } },
        saveLabel = purpose.saveLabel
    )
}
