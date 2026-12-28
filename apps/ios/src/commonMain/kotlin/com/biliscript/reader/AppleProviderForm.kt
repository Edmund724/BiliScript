package com.biliscript.reader

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Icon
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private fun String.host() = removePrefix("https://").substringBefore('/')

private fun String.invalidAddress() =
    !startsWith("https://") || host().isBlank() || '@' in host() ||
        any { it.isWhitespace() || it.isISOControl() || it in "\\?#" }

@Composable
internal fun AppleProviderForm(
    saved: SavedModels, index: Int, catalog: ModelCatalog, vault: ModelVault,
    editor: CoreReader, editing: Boolean, onClose: () -> Unit, onSaved: (ChatModel?) -> Unit,
    onOpenKeyPage: (String) -> Boolean,
    probe: suspend (ChatModel, Boolean, String?) -> List<String>?
) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val current = saved.items.getOrNull(index)
    val ids = remember(saved) { saved.items.mapTo(mutableSetOf()) { it.providerId } }
    // 翻译专用服务不能设为对话模型。
    val presets = remember(catalog) { catalog.presets.filterNot { it.id == "siliconflow-translate" } }
    var seed by remember { mutableStateOf(current?.draft() ?: presets.first { it.id == "custom" }.newDraft(ids)) }
    var form by remember { mutableStateOf(seed) }
    var guard by remember { mutableStateOf(current?.enableCostGuard == true) }
    var preferred by remember { mutableStateOf(current?.name) }
    val selected = preferred?.takeIf { it in form.models } ?: form.models.firstOrNull()
    val secret = remember(form.baseUrl, form.protocol, form.presetId) { TextFieldState() }
    val hasKey = current?.apiKey?.isNotEmpty() == true
    val changedAddress = seed.baseUrl != form.baseUrl.trim().trimEnd('/') || seed.protocol != form.protocol
    val mayReuse = hasKey && !changedAddress
    val keyReady = !form.requiresKey || secret.text.isNotBlank() || mayReuse
    val idError = when {
        form.id.isBlank() -> "请填写平台标识。"
        form.id.any { it.isWhitespace() || it.isISOControl() } -> "平台标识不能包含空白或控制字符。"
        current == null && form.id in ids -> "平台标识重复，请修改后重试。"
        else -> null
    }
    val invalid = form.baseUrl.trim().invalidAddress()
    var testing by remember { mutableStateOf(false) }
    var fetching by remember { mutableStateOf(false) }
    var running by remember { mutableStateOf<Job?>(null) }
    var passed by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<ProviderFailure?>(null) }
    var remote by remember { mutableStateOf(emptyList<String>()) }
    var fetchFailure by remember { mutableStateOf<ProviderFailure?>(null) }
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }
    var listConsent by remember { mutableStateOf<String?>(null) }
    val busy = testing || fetching || saving
    val ready = !busy && !invalid && idError == null && selected != null && keyReady
    val vaultError = "模型设置已更改或钥匙串不可用，请解锁设备并重新打开设置。"
    fun finishEditing() {
        focus.clearFocus()
        keyboard?.hide()
    }
    fun clearProbe(clearModels: Boolean = true) {
        running?.cancel()
        running = null
        testing = false
        fetching = false
        passed = false
        failure = null
        listConsent = null
        saveError = null
        if (clearModels) {
            remote = emptyList()
            fetchFailure = null
        }
    }
    LaunchedEffect(secret.text) { clearProbe() }

    fun launchProbe(list: Boolean, approved: String? = null) {
        finishEditing()
        if (busy) return
        clearProbe(list)
        val input = form.input(index, selected, secret.text.toString(), guard)
        val model = vault.previewModel(input)
        if (model == null || !model.enabled || !list && model.name.isEmpty()) {
            val issue = ProviderFailure("无法检测", "请检查平台是否启用、HTTPS 地址、密钥和模型名称。")
            if (list) fetchFailure = issue else failure = issue
            return
        }
        if (list) {
            val alternate = model.alternateListUrl(presets.firstOrNull { it.id == model.presetId })
            if (alternate != null && alternate != approved) {
                listConsent = alternate
                return
            }
        }
        fetching = list
        testing = !list
        running = scope.launch {
            val result = probe(model, list, approved)
            testing = false
            fetching = false
            val issue = ProviderFailure("连接失败", "请检查服务地址、密钥和额度。")
            when {
                list && result == null -> fetchFailure = issue
                list && result.isNullOrEmpty() -> fetchFailure = ProviderFailure("未发现模型", "请手动添加模型 ID。")
                list -> remote = result.orEmpty()
                result != null -> passed = true
                else -> failure = issue
            }
        }
    }

    fun commit(success: Boolean) {
        if (success) onSaved(vault.readModels()?.current) else saveError = vaultError
    }
    fun save() {
        if (!ready) return
        finishEditing()
        val draft = form
        val input = draft.input(index, selected, secret.text.toString(), guard)
        val model = vault.previewModel(input)
        if (model == null) {
            saveError = "请检查 HTTPS 地址和密钥，或重新打开设置。"
            return
        }
        saving = true
        scope.launch {
            try {
                editor.checkProvider(model)
                if (draft == form && input.replacementKey == secret.text.toString() && input.enableCostGuard == guard) {
                    commit(vault.saveModel(input))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                saveError = "无法保存此平台，请检查接口协议、标识和模型列表。"
            } finally {
                saving = false
            }
        }
    }

    ProviderEditor(
        options = catalog.options, family = ProviderFamily.AI, presets = presets,
        draft = form, initialDraft = seed,
        status = ProviderEditorStatus(
            loading = false, loadError = null, isEditing = current != null,
            isDirty = form != seed || secret.text.isNotEmpty() || guard != (current?.enableCostGuard == true),
            hasSavedKey = mayReuse, isTencent = false,
            baseUrlError = "请输入不含凭据和查询参数的 HTTPS 地址。".takeIf { invalid && form.baseUrl.isNotBlank() },
            baseUrlChangedWithSavedKey = changedAddress && hasKey,
            idError = idError, modelMissing = selected == null, testing = testing, testPassed = passed,
            testFailure = failure, canTest = ready && form.enabled,
            fetchingModels = fetching, remoteModelsFailure = fetchFailure, saving = saving,
            saveError = saveError, canSave = ready
        ),
        remoteModels = remote, providerHost = { it.host() },
        onDraftChange = { next ->
            if (!saving) {
                clearProbe(next.baseUrl != form.baseUrl || next.protocol != form.protocol)
                form = next
            }
        },
        onSelectPresetForCreate = {
            clearProbe()
            seed = it.newDraft(ids)
            form = seed
            preferred = null
        },
        onTestConnection = { launchProbe(false) },
        onFetchRemoteModels = { launchProbe(true) },
        onSave = ::save,
        onBack = { if (!saving) onClose() },
        onOpenKeyPage = { if (!onOpenKeyPage(it)) saveError = "无法打开密钥页面，请检查系统浏览器。" },
        trailing = {
            if (editing) {
                BiliTouchIconButton(
                    onClick = ::finishEditing, contentDescription = "收起键盘",
                    modifier = Modifier.testTag("model-dismiss-keyboard")
                ) { Icon(ReaderIcons.keyboardArrowDown, contentDescription = null) }
            } else if (testing || fetching) {
                BiliSecondaryButton("停止", { clearProbe() }, Modifier.testTag("model-stop"))
            }
        },
        extraFields = {
            if (form.models.size > 1) {
                SettingsGroupCard(title = "模型选择") {
                    SettingsPickerRow(
                        title = "使用模型", options = form.models.map { SettingsOption(it, it) },
                        selected = selected.orEmpty(), valueBelowTitle = selected,
                        enabled = !busy, testTag = "model-current",
                        onSelect = { clearProbe(false); preferred = it }
                    )
                }
            }
            CostGuardSettings(guard, { guard = it }, !busy, "高费用任务开始前确认", "model-cost-guard")
            if (current != null) {
                ModelDeleteButton(current.providerName, !busy) { commit(vault.removeModel(index)) }
            }
        },
        credentials = {
            SettingsSecretField(
                label = "API Key", state = secret, enabled = !busy, monospace = true,
                placeholder = if (mayReuse) "留空保留原密钥" else "输入 API Key",
                supportingText = "接口地址或协议已修改，请重新填写密钥。".takeIf { changedAddress && hasKey },
                fieldTestTag = "model-key"
            )
        }
    )
    listConsent?.let { target ->
        BiliConfirmDialog(
            title = "使用预设的模型目录？",
            message = "仅本次将此平台密钥发送到 $target，用于读取模型列表。",
            confirmLabel = "获取模型", onConfirm = { launchProbe(true, target) },
            onDismiss = { listConsent = null }
        )
    }
}
