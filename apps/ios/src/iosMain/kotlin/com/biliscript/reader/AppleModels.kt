package com.biliscript.reader

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*

class ModelInput(
    val position: Int, val endpoint: String, val name: String,
    val replacementKey: String, val enableCostGuard: Boolean
)

class SavedModels(val items: List<ChatModel>, val selected: Int) {
    internal val current get() = items.getOrNull(selected)
}

interface ModelVault {
    fun readModels(): SavedModels?
    fun previewModel(input: ModelInput): ChatModel?
    fun saveModel(input: ModelInput): Boolean
    fun selectModel(position: Int): Boolean
    fun removeModel(position: Int): Boolean
}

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
    AppleSettingsSheet(if (transcription) "语音转写" else "模型设置", onClose) {
        if (purpose == ModelPurpose.TRANSCRIBE) {
            Text("将分段上传当前分 P 的音频至以下语音识别服务，可能产生费用。密钥保存在本机钥匙串。",
                style = BiliScriptTheme.typography.supportingText, color = colors.textSecondary)
        }
        val index = editing
        when {
            saved == null -> Text("无法读取钥匙串，请解锁设备后重试。", color = colors.danger)
            index != null -> ModelForm(index, saved.items.getOrNull(index), vault, purpose, ::commit)
            else -> ModelAccounts(
                items = saved.items.map { ModelAccount(it.name, it.baseUrl) },
                selected = saved.selected,
                onSelect = { commit(vault.selectModel(it)) },
                onEdit = { editing = it },
                onAdd = { editing = -1 }
            )
        }
        error?.let { Text(it, color = colors.danger) }
    }
}

@Composable
private fun ModelForm(
    index: Int, current: ChatModel?, vault: ModelVault,
    purpose: ModelPurpose, commit: (Boolean, ChatModel?) -> Unit
) {
    val transcription = purpose.transcription
    val focus = LocalFocusManager.current
    var endpoint by remember { mutableStateOf(current?.baseUrl.orEmpty()) }
    var name by remember { mutableStateOf(current?.name ?: if (transcription) "whisper-1" else "") }
    val secret = remember { TextFieldState() }
    var guard by remember { mutableStateOf(current?.enableCostGuard == true) }
    var status by remember { mutableStateOf<String?>(null) }
    var models by remember { mutableStateOf(emptyList<String>()) }
    var probe by remember { mutableStateOf<ModelProbe?>(null) }
    fun input() = ModelInput(index, endpoint, name, secret.text.toString(), guard)
    fun probeModels(list: Boolean) {
        focus.clearFocus()
        val model = vault.previewModel(input())
        if (model == null || !list && model.name.isEmpty()) {
            status = "请核对 HTTPS 地址、密钥和模型名称。"
            return
        }
        status = null
        probe = ModelProbe(model, list) { result ->
            probe = null
            when {
                result == null -> status = "连接失败，请检查服务地址、密钥和额度。"
                !list -> status = "连接成功"
                result.isEmpty() -> status = "没有可用的模型，请手动填写。"
                else -> models = result
            }
        }
    }
    DisposableEffect(Unit) { onDispose { probe?.cancel() } }
    LaunchedEffect(secret.text) { models = emptyList(); status = null }
    ModelAccountEditor(
        endpoint = endpoint,
        name = name,
        secret = secret,
        costGuard = guard.takeUnless { transcription },
        savedEndpoint = current?.baseUrl,
        onEndpointChange = {
            endpoint = it
            models = emptyList()
            status = null
            secret.edit { replace(0, length, "") }
        },
        onNameChange = {
            name = it
            models = emptyList()
            status = null
        },
        onCostGuardChange = if (transcription) null else { value -> guard = value },
        busy = probe != null,
        status = status,
        models = models,
        onListModels = if (transcription) null else ({ probeModels(true) }),
        onTest = if (transcription) null else ({ probeModels(false) }),
        onStop = if (transcription) null else ({ probe?.cancel(); probe = null }),
        onDismissModels = if (transcription) null else ({ models = emptyList() }),
        onSave = {
            val draft = input()
            val model = vault.previewModel(draft)
            if (model?.name.isNullOrBlank()) status = "请填写 HTTPS 服务地址、模型名称和密钥。"
            else commit(vault.saveModel(draft), model)
        },
        onDelete = current?.let { { commit(vault.removeModel(index), null) } },
        saveLabel = purpose.saveLabel
    )
}
