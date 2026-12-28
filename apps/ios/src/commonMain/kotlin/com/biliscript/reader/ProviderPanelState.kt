package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.BiliConfirmDialog

internal class ProviderEditorTarget(val position: Int, val presetId: String)

@Stable
internal open class ProviderPanelState(
    val family: ProviderFamily, private val vault: ModelVault, initial: SavedModels,
    catalog: ModelCatalog, private val onChanged: () -> Unit
) {
    val presets = catalog.editablePresets
    val options = catalog.options
    var saved by mutableStateOf(initial)
        private set
    var editor by mutableStateOf<ProviderEditorTarget?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    val providers by derivedStateOf {
        saved.items.map { service ->
            val type = when (family) {
                ProviderFamily.AI -> null
                ProviderFamily.SEARCH -> service.protocol
                ProviderFamily.ASR -> service.recognitionType
            }
            val hasKey = if (type == "deepseek-asr") RecognitionSnapshot(service, saved.references).deepSeek != null
                else service.apiKey.isNotEmpty()
            ProviderItem(
                id = service.providerId, name = service.providerName, baseUrl = service.baseUrl,
                presetId = service.presetId, type = type, enabled = service.enabled,
                requiresKey = service.requiresKey, hasSavedKey = hasKey, protocol = service.protocol,
                model = service.name, models = service.models, supportsTimestamps = service.supportsTimestamps
            )
        }
    }
    val actions = ProviderActions(
        providerHost = { it.removePrefix("https://").substringBefore('/') },
        onToggleEnabled = { _, item, enabled ->
            if (enabled && (item.requiresKey || item.type == "deepseek-asr") && !item.hasSavedKey) edit(item.id)
            else refresh(vault.setModelEnabled(item.id, enabled))
        },
        onEditProvider = { _, id -> edit(id) },
        onAddFromPreset = { _, id -> editor = ProviderEditorTarget(-1, id) },
        onDeleteProvider = { _, item ->
            val index = position(item.id)
            refresh(index >= 0 && vault.removeModel(index))
        }
    )

    private fun position(id: String) = saved.items.indexOfFirst { it.providerId == id }

    private fun edit(id: String) {
        val index = position(id)
        val row = saved.items.getOrNull(index) ?: return refresh(false)
        editor = ProviderEditorTarget(index, row.presetId)
    }

    fun closeEditor(committed: Boolean) {
        editor = null
        if (committed) refresh(true)
    }

    protected fun refresh(committed: Boolean) {
        val latest = vault.readModels()
        if (latest != null) saved = latest
        error = if (committed && latest != null) null else "平台配置已更改或钥匙串不可用，请重新打开设置。"
        onChanged()
    }

    fun setCostGuard(enabled: Boolean) {
        check(family == ProviderFamily.AI)
        val current = saved.current ?: return
        val input = current.draft().input(saved.selected, current.name, "", enabled)
        refresh(vault.saveModel(input))
    }

    fun selectRecognition(id: String) {
        check(family == ProviderFamily.ASR)
        val index = position(id)
        refresh((id.isEmpty() || index >= 0) && vault.selectModel(index))
    }
}

@Composable
internal fun ProviderPanel(state: ProviderPanelState, language: String, onLanguageChange: (String) -> Unit) {
    val profile = state.saved.current
    when (state.family) {
        ProviderFamily.AI -> AiProvidersSettingsPanel(
            settings = MobileSettings(enableCostGuard = profile?.enableCostGuard == true),
            aiProviders = state.providers, aiPresets = state.presets, providerActions = state.actions,
            onCostGuardChange = state::setCostGuard, costGuardEnabled = profile != null,
            costGuardTitle = if (profile == null) "请先选择可用模型" else profile.providerName + " · 高费用任务开始前确认"
        )
        ProviderFamily.ASR -> SubtitleRecognitionSettingsPanel(
            settings = MobileSettings(options = state.options, asrLanguage = language),
            asrProviders = state.providers, asrPresets = state.presets, providerActions = state.actions,
            selectedProviderId = if (state.saved.automaticRecognition) "" else profile?.providerId,
            onProviderChange = state::selectRecognition, onLanguageChange = onLanguageChange,
            uploadNotice = "转写无字幕视频时，确认后才会上传音频到所选平台，可能产生费用。"
        )
        ProviderFamily.SEARCH -> error("联网搜索由总结与对话设置管理")
    }
}

@Composable
internal fun TranscriptionConsent(
    saved: SavedModels, position: Int, vault: ModelVault,
    onClose: () -> Unit, onConfirmed: (ChatModel) -> Unit, onStale: () -> Unit
) {
    val service = saved.items[position]
    val cost = if (service.baseUrl.trimEnd('/') == "https://api.siliconflow.cn/v1" ||
        service.presetId == SILICONFLOW_ASR_PRESET_ID) SILICONFLOW_ASR_PRESET_NOTE else "可能产生费用。"
    BiliConfirmDialog(
        title = "上传当前分 P 的音频？",
        message = "音频将分段上传至 " + service.providerName + "（" + service.baseUrl + "）进行转写。" + cost,
        confirmLabel = "确认上传并转写",
        confirmModifier = Modifier.testTag("confirm-transcription"),
        onDismiss = onClose,
        onConfirm = {
            onClose()
            val fresh = vault.readModels()
            val requested = RecognitionSnapshot(service, saved.references)
            if (fresh == null || saved.selected != fresh.selected || saved.automaticRecognition != fresh.automaticRecognition ||
                !requested.matches(RecognitionSnapshot(fresh.items.getOrNull(position), fresh.references)) ||
                (position != fresh.selected && !vault.selectModel(position))) {
                onStale()
            } else {
                onConfirmed(service)
            }
        }
    )
}
