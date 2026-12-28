package com.biliscript.reader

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

private const val DEEPSEEK_ASR = "deepseek-asr"

private fun String.host() = removePrefix("https://").substringBefore('/')

private fun String.invalidAddress() =
    !startsWith("https://") || host().isBlank() || '@' in host() ||
        any { it.isWhitespace() || it.isISOControl() || it in "\\?#" }

@Composable
internal fun AppleProviderForm(
    saved: SavedModels, index: Int, catalog: ModelCatalog, vault: ModelVault,
    editor: CoreReader, editing: Boolean, onClose: () -> Unit, onSaved: (ChatModel?) -> Unit,
    onOpenKeyPage: (String) -> Boolean,
    probe: suspend (ChatModel, Boolean, String?) -> List<String>?,
    family: ProviderFamily = ProviderFamily.AI, references: List<ChatModel> = emptyList(),
    recognitionLanguage: String = "auto", onLanguageSaved: (String) -> Unit = {},
    initialPresetId: String = "custom", preserveSelection: Boolean = false,
    exitRequested: MutableState<Boolean> = remember { mutableStateOf(false) }
) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    var position by remember { mutableIntStateOf(index) }
    val current = saved.items.getOrNull(position)
    val ids = remember(saved) { saved.items.mapTo(mutableSetOf()) { it.providerId } }
    val chat = family == ProviderFamily.AI
    val recognition = family == ProviderFamily.ASR
    val presets = remember(catalog) { catalog.editablePresets }
    val options = remember(catalog, family) {
        if (recognition) catalog.options.copy(
            asrTypes = catalog.options.asrTypes.filter { option -> presets.any { it.type == option.value } }
        ) else catalog.options
    }
    var seed by remember { mutableStateOf(current?.draft(family) ?: presets.first { it.id == initialPresetId }.newDraft(ids, family)) }
    var form by remember { mutableStateOf(seed) }
    var language by remember { mutableStateOf(recognitionLanguage) }
    val initialGuard = chat && saved.enableCostGuard
    var guard by remember { mutableStateOf(initialGuard) }
    var preferred by remember { mutableStateOf(current?.name) }
    val selected = preferred?.takeIf { it in form.models } ?: form.models.firstOrNull()
    val tencent = form.type == "tencent-asr"
    val deepSeek = form.type == DEEPSEEK_ASR
    // 核心的时间戳与凭据迁移判断仍识别保留标识，不能把它沿用到其他接口。
    val reserved = recognition && form.id.trim() == DEEPSEEK_ASR
    val conflict = reserved && !deepSeek
    var pendingCopy by remember { mutableStateOf<ProviderForm?>(null) }
    val credentials = remember(position, form.baseUrl, form.protocol, form.presetId, form.type) { ProviderCredentials(tencent) }
    val hasKey = current?.apiKey?.isNotEmpty() == true
    val changedAddress = current != null && (seed.baseUrl != form.baseUrl.trim().trimEnd('/') ||
        seed.protocol != form.protocol || seed.type != form.type || seed.presetId != form.presetId)
    val mayReuse = hasKey && !changedAddress && !conflict
    val deepSeekAvailable = remember(references) { RecognitionSnapshot(null, references).deepSeek != null }
    val keyReady = if (deepSeek) deepSeekAvailable else !form.requiresKey || credentials.complete(mayReuse)
    val modelMissing = if (chat) selected == null else recognition && !deepSeek && form.model.isBlank()
    val idError = when {
        form.id.isBlank() -> "请填写平台标识。"
        form.id.any { it.isWhitespace() || it.isISOControl() } -> "平台标识不能包含空白或控制字符。"
        conflict && current != null -> "此标识仅适用于 DeepSeek。请在下方另存为新平台，或恢复 DeepSeek。恢复后保存会清除原密钥。"
        conflict -> "此标识仅适用于 DeepSeek，请填写其他标识。"
        current == null && form.id in ids -> "平台标识重复，请修改后重试。"
        else -> null
    }
    val endpointError = when {
        form.baseUrl.trim().invalidAddress() -> "请输入不含凭据和查询参数的 HTTPS 地址。"
        tencent && form.baseUrl.trimEnd('/') != TENCENT_STANDARD -> "腾讯云签名仅支持官方语音识别地址。"
        deepSeek && form.baseUrl.trimEnd('/') != DEEPSEEK_BASE -> "仅支持官方 DeepSeek 语音识别地址。"
        else -> null
    }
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
    var confirmProbe by remember { mutableStateOf(false) }
    var confirmRemoval by remember(credentials) { mutableStateOf(false) }
    val busy = testing || fetching || saving
    val dirty = form != seed || !credentials.empty || credentials.clearing || guard != initialGuard ||
        (chat && preferred != current?.name) || (recognition && language != recognitionLanguage)
    val ready = !busy && endpointError == null && idError == null && !modelMissing && keyReady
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
    LaunchedEffect(credentials.secret.text, credentials.id.text, credentials.app.text, credentials.clearing) { clearProbe() }

    fun startNew(draft: ProviderForm) {
        clearProbe()
        position = -1
        seed = draft
        form = draft
        preferred = null
    }

    fun presetFor(type: String) = presets.first {
        if (type == "openai-transcriptions") it.id == "custom" else it.type == type
    }

    fun launchProbe(list: Boolean, approved: String? = null) {
        finishEditing()
        if (busy) return
        if (credentials.clearing) {
            if (list) fetchFailure = ProviderFailure("无法拉取模型", "请先取消清除已保存密钥。")
            return
        }
        clearProbe(list)
        val input = form.input(position, selected, credentials.value(), guard, family)
        val model = vault.previewModel(input)
        if (model == null || !model.enabled || !list && modelMissing) {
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
        val removal = if (credentials.clearing) current?.takeIf { mayReuse } ?: return else null
        val input = draft.input(position, selected, credentials.value(), guard, family, removal)
        val model = vault.previewModel(input)
        if (model == null) {
            saveError = if (removal != null) vaultError else "请检查 HTTPS 地址和密钥，或重新打开设置。"
            return
        }
        saving = true
        scope.launch {
            try {
                editor.checkProvider(model, family, references, input.clearSavedKey)
                if (draft == form && input.replacementKey == credentials.value() &&
                    input.clearSavedKey == credentials.clearing && input.enableCostGuard == guard) {
                    val savedModel = vault.saveModel(
                        input, updateCostGuard = guard != initialGuard,
                        preserveSelection = preserveSelection || (index >= 0 && position == -1)
                    )
                    if (savedModel && recognition) onLanguageSaved(language)
                    commit(savedModel)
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
        options = options, family = family, presets = presets,
        draft = form, initialDraft = seed,
        status = ProviderEditorStatus(
            loading = false, loadError = null, isEditing = current != null,
            isDirty = dirty,
            hasSavedKey = if (deepSeek) deepSeekAvailable else mayReuse, isTencent = tencent,
            baseUrlError = endpointError.takeIf { form.baseUrl.isNotBlank() },
            baseUrlChangedWithSavedKey = changedAddress && hasKey,
            idError = idError, modelMissing = modelMissing, testing = testing, testPassed = passed,
            testFailure = failure, canTest = ready && form.enabled && !credentials.clearing,
            fetchingModels = fetching, remoteModelsFailure = fetchFailure, saving = saving,
            saveError = saveError, canSave = ready
        ),
        remoteModels = remote, providerHost = { it.host() },
        onDraftChange = { next ->
            if (!saving) {
                clearProbe(next.baseUrl != form.baseUrl || next.protocol != form.protocol)
                form = when {
                    next.type == form.type -> next
                    family == ProviderFamily.SEARCH && form.presetId == "custom" -> next
                    else -> {
                        val replacement = presetFor(next.type).newDraft(ids, family).copy(enabled = next.enabled)
                        when {
                            recognition && current == null -> replacement
                            reserved && next.type != DEEPSEEK_ASR -> {
                                pendingCopy = replacement
                                form
                            }
                            else -> replacement.copy(id = next.id)
                        }
                    }
                }
            }
        },
        onSelectPresetForCreate = { startNew(it.newDraft(ids, family)) },
        onTestConnection = { if (chat) launchProbe(false) else confirmProbe = true },
        onFetchRemoteModels = { launchProbe(true) },
        onSave = {
            if (credentials.clearing) {
                finishEditing()
                confirmRemoval = true
            } else save()
        },
        onBack = { exitRequested.value = true },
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
            if (conflict && current != null) {
                SettingsGroupCard(title = "修复转写平台") {
                    BiliPrimaryButton("另存为新平台", {
                        val preset = presets.firstOrNull { it.id == form.presetId && it.type == form.type }
                            ?: presetFor(form.type)
                        val draft = preset.newDraft(ids, family)
                        startNew(draft.copy(name = form.name, baseUrl = form.baseUrl, model = form.model,
                            enabled = form.enabled, supportsTimestamps = form.supportsTimestamps))
                    }, Modifier.testTag("asr-resolve-copy"))
                    BiliSecondaryButton("恢复 DeepSeek", {
                        form = presetFor(DEEPSEEK_ASR).newDraft(ids, family).copy(id = form.id, enabled = form.enabled)
                    }, Modifier.testTag("asr-restore-deepseek"))
                }
            }
            if (chat && form.models.size > 1) {
                SettingsGroupCard(title = "模型选择") {
                    SettingsPickerRow(
                        title = "使用模型", options = form.models.map { SettingsOption(it, it) },
                        selected = selected.orEmpty(), valueBelowTitle = selected,
                        enabled = !busy, testTag = "model-current",
                        onSelect = { clearProbe(false); preferred = it }
                    )
                }
            }
            if (chat) CostGuardSettings(guard, { guard = it }, !busy, "所有模型的高费用任务开始前确认", "model-cost-guard")
            if (recognition) {
                SettingsGroupCard(title = "转写策略") {
                    SettingsSegmentedField(
                        title = "语音识别语种", selected = language, onSelect = { language = it },
                        options = catalog.options.asrLanguages.map { BiliSegmentOption(it.value, it.label) },
                        enabled = !busy, testTag = "settings_asr_language_segment"
                    )
                }
            }
            if (current != null) {
                ModelDeleteButton(current.providerName, !busy) { commit(vault.removeModel(position)) }
            }
        },
        credentials = {
            credentials.Fields(mayReuse, changedAddress && hasKey, !busy, form.requiresKey)
        }
    )
    if (confirmRemoval && current != null) {
        BiliConfirmDialog(
            title = "清除已保存密钥？", message = saved.removalNotice(family, current, form.enabled),
            confirmLabel = "清除并保存", destructive = true,
            confirmModifier = Modifier.testTag("provider_confirm_clear_key"),
            onConfirm = {
                confirmRemoval = false
                save()
            },
            onDismiss = {
                confirmRemoval = false
                credentials.markForRemoval(false)
            }
        )
    }
    if (exitRequested.value) {
        LaunchedEffect(Unit) {
            if (saving || !dirty) {
                exitRequested.value = false
                if (!saving) onClose()
            } else finishEditing()
        }
        if (!saving && dirty) BiliConfirmDialog(
            title = "放弃未保存的修改？",
            message = "当前平台配置尚未保存，离开后修改内容将丢失。",
            confirmLabel = "放弃修改", dismissLabel = "继续编辑", destructive = true,
            onConfirm = {
                exitRequested.value = false
                onClose()
            },
            onDismiss = { exitRequested.value = false }
        )
    }
    pendingCopy?.let { draft ->
        BiliConfirmDialog(
            title = "另存为新平台？",
            message = "当前标识仅适用于 DeepSeek。将保留原平台和默认选择，请在新平台中填写凭据并保存。",
            confirmLabel = "另存为新平台", confirmModifier = Modifier.testTag("asr-save-copy"),
            onConfirm = {
                pendingCopy = null
                startNew(draft)
            },
            onDismiss = { pendingCopy = null }
        )
    }
    if (confirmProbe) {
        BiliConfirmDialog(
            title = if (recognition) "测试语音识别平台？" else "测试搜索平台？",
            message = "将向 " + form.baseUrl.host() + if (recognition) " 上传一秒静音进行识别，可能产生费用。"
                else " 发送一次「联网搜索测试」查询，可能消耗额度。",
            confirmLabel = "继续测试", onConfirm = { confirmProbe = false; launchProbe(false) },
            onDismiss = { confirmProbe = false }
        )
    }
    listConsent?.let { target ->
        BiliConfirmDialog(
            title = "使用预设的模型目录？",
            message = "仅本次将此平台密钥发送到 $target，用于读取模型列表。",
            confirmLabel = "获取模型", onConfirm = { launchProbe(true, target) },
            onDismiss = { listConsent = null }
        )
    }
}
