package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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
internal fun ModelSettings(vault: ModelVault, onSaved: (ChatModel?) -> Unit, onClose: () -> Unit) {
    val saved = remember(vault) { vault.readModels() }
    var editing by remember { mutableStateOf(if (saved?.items?.isEmpty() == true) -1 else null) }
    var error by remember { mutableStateOf<String?>(null) }
    val colors = BiliScriptTheme.colors
    fun commit(success: Boolean) {
        if (success) onSaved(vault.readModels()?.current)
        else error = "模型设置已更改或钥匙串不可用，请解锁设备并重新打开设置。"
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.widthIn(max = 560.dp).fillMaxSize(), color = colors.canvas) {
            Column(
                Modifier.safeDrawingPadding().imePadding().verticalScroll(rememberScrollState())
                    .padding(BiliScriptTheme.pageGutter),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("模型设置", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                    TextButton(onClick = onClose) { Text("取消") }
                }
                val index = editing
                when {
                    saved == null -> Text("无法读取钥匙串，请解锁设备后重试。", color = colors.danger)
                    index != null -> ModelForm(
                        index, saved.items.getOrNull(index), vault, ::commit
                    )
                    else -> {
                        saved.items.forEachIndexed { i, item ->
                            BiliSurfaceCard {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(item.name, style = BiliScriptTheme.typography.listTitle,
                                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("model-title-$i"))
                                        Text(item.baseUrl, style = BiliScriptTheme.typography.listMetadata,
                                            color = colors.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    TextButton(
                                        onClick = { commit(vault.selectModel(i)) },
                                        enabled = i != saved.selected, modifier = Modifier.testTag("select-model-$i")
                                    ) { Text(if (i == saved.selected) "使用中" else "使用") }
                                    TextButton(
                                        onClick = { editing = i }, modifier = Modifier.testTag("edit-model-$i")
                                    ) { Text("编辑") }
                                }
                            }
                        }
                        BiliPrimaryButton("添加模型", { editing = -1 }, Modifier.fillMaxWidth().testTag("model-add"))
                    }
                }
                error?.let { Text(it, color = colors.danger) }
            }
        }
    }
}

@Composable
private fun ModelForm(index: Int, current: ChatModel?, vault: ModelVault, commit: (Boolean) -> Unit) {
    val colors = BiliScriptTheme.colors
    val focus = LocalFocusManager.current
    var endpoint by remember { mutableStateOf(current?.baseUrl.orEmpty()) }
    var name by remember { mutableStateOf(current?.name.orEmpty()) }
    val secret = remember { TextFieldState() }
    var guard by remember { mutableStateOf(current?.enableCostGuard == true) }
    var confirming by remember { mutableStateOf(false) }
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
    val enabled = probe == null
    BiliInputField(
        endpoint, {
            endpoint = it
            models = emptyList()
            status = null
            secret.edit { replace(0, length, "") }
        },
        "HTTPS 服务地址（含 /v1）", inputTestTag = "model-endpoint",
        enabled = enabled, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri)
    )
    BiliInputField(name, { name = it; status = null }, "模型名称", inputTestTag = "model-name", enabled = enabled)
    OutlinedSecureTextField(
        state = secret, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("model-key"),
        textObfuscationMode = TextObfuscationMode.Hidden,
        placeholder = { Text(if (current?.baseUrl == endpoint) "留空保留原密钥" else "API Key") }
    )
    LaunchedEffect(secret.text) { models = emptyList(); status = null }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("高费用任务开始前确认", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(guard, { guard = it }, enabled = enabled, modifier = Modifier.testTag("model-cost-guard"))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) {
        BiliSecondaryButton("获取模型", { probeModels(true) }, Modifier.weight(1f), enabled = enabled)
        BiliSecondaryButton("测试连接", { probeModels(false) }, Modifier.weight(1f), enabled = enabled)
    }
    if (!enabled) TextButton(onClick = { probe?.cancel(); probe = null }) { Text("停止检测") }
    if (models.isNotEmpty()) {
        DropdownMenu(true, onDismissRequest = { models = emptyList() }) {
            models.forEach { model ->
                DropdownMenuItem(text = { Text(model) }, onClick = { name = model; models = emptyList() })
            }
        }
    }
    status?.let { Text(it, style = BiliScriptTheme.typography.supportingText) }
    BiliPrimaryButton("保存并使用", {
        focus.clearFocus()
        val draft = input()
        if (vault.previewModel(draft)?.name.isNullOrBlank()) status = "请填写 HTTPS 服务地址、模型名称和密钥。"
        else commit(vault.saveModel(draft))
    }, Modifier.fillMaxWidth().testTag("model-save"), enabled = enabled)
    if (current != null) {
        TextButton(onClick = { confirming = true }, enabled = enabled, modifier = Modifier.testTag("model-delete")) {
            Text("删除模型", color = colors.danger)
        }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text("删除模型及其密钥？") },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text("取消") } },
            confirmButton = {
                TextButton(onClick = { confirming = false; commit(vault.removeModel(index)) },
                    modifier = Modifier.testTag("confirm-model-delete")) { Text("确认删除", color = colors.danger) }
            }
        )
    }
}
