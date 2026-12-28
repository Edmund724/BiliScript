package com.biliscript.reader

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.settings.*
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal class AppleProviderEdit(
    val target: ProviderEditorTarget, val position: Int, val presetId: String,
    val saved: SavedModels, val vault: ModelVault, val close: (Boolean) -> Unit
)

// 设置页会在单栏和双栏之间重建详情。编辑器与原账户快照只在本次设置会话中存活。
@Stable
internal class ProviderPages {
    val ai = mutableStateOf<ProviderPanelState?>(null)
    val recognition = mutableStateOf<ProviderPanelState?>(null)
    val search = mutableStateOf<SearchPanelState?>(null)
    val editor get() = ai.value?.editor ?: recognition.value?.editor ?: search.value?.editor
}

@Composable
internal fun <T : ProviderPanelState> ProviderDirectory(
    page: MutableState<T?>, load: suspend () -> T, content: @Composable (T) -> Unit
) {
    var attempt by remember(page) { mutableIntStateOf(0) }
    var failed by remember(page) { mutableStateOf(false) }
    DisposableEffect(page) {
        onDispose {
            if (page.value?.editor == null) page.value = null
        }
    }
    LaunchedEffect(page, attempt) {
        if (page.value != null) return@LaunchedEffect
        failed = false
        try {
            val loaded = load()
            currentCoroutineContext().ensureActive()
            page.value = loaded
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    val state = page.value
    if (state == null) {
        if (failed) {
            Text("无法读取平台配置，请解锁设备后重试。", color = BiliScriptTheme.colors.danger)
            BiliSecondaryButton("重试", { attempt++ })
        } else CircularProgressIndicator()
        return
    }
    content(state)
    state.error?.let { Text(it, color = BiliScriptTheme.colors.danger) }
}

@Stable
internal open class ProviderPanelState(
    val family: ProviderFamily, private val vault: ModelVault, initial: SavedModels,
    catalog: ModelCatalog, private val onChanged: () -> Unit
) {
    val presets = catalog.editablePresets
    val options = catalog.options
    var saved by mutableStateOf(initial)
        private set
    var editor by mutableStateOf<AppleProviderEdit?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    val providers by derivedStateOf {
        saved.items.map { service ->
            if (family == ProviderFamily.ASR && service.recognitionType == "deepseek-asr") {
                service.providerItem(family, hasKey = RecognitionSnapshot(service, saved.references).deepSeek != null)
            } else service.providerItem(family)
        }
    }
    val actions = ProviderActions(
        providerHost = { it.removePrefix("https://").substringBefore('/') },
        onToggleEnabled = { _, item, enabled ->
            if (enabled && (item.requiresKey || item.type == "deepseek-asr") && !item.hasSavedKey) {
                openEditor(ProviderEditorTarget.Existing(family, item.id))
            } else refresh(vault.setModelEnabled(item.id, enabled))
        },
        onOpenEditor = ::openEditor,
        onDeleteProvider = { _, item ->
            val index = position(item.id)
            refresh(index >= 0 && vault.removeModel(index))
        }
    )

    private fun position(id: String) = saved.items.indexOfFirst { it.providerId == id }

    private fun openEditor(target: ProviderEditorTarget) {
        check(target.family == family)
        editor = when (target) {
            is ProviderEditorTarget.Existing -> {
                val index = position(target.providerId)
                val row = saved.items.getOrNull(index) ?: return refresh(false)
                AppleProviderEdit(target, index, row.presetId, saved, vault, ::closeEditor)
            }
            is ProviderEditorTarget.New -> AppleProviderEdit(target, -1, target.presetId, saved, vault, ::closeEditor)
        }
    }

    private fun closeEditor(committed: Boolean) {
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
        refresh(vault.setCostGuard(enabled))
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
            settings = MobileSettings(enableCostGuard = state.saved.enableCostGuard),
            aiProviders = state.providers, aiPresets = state.presets, providerActions = state.actions,
            onCostGuardChange = state::setCostGuard
        )
        ProviderFamily.ASR -> SubtitleRecognitionSettingsPanel(
            settings = MobileSettings(options = state.options, asrLanguage = language),
            asrProviders = state.providers, asrPresets = state.presets, providerActions = state.actions,
            selectedProviderId = if (state.saved.automaticRecognition) "" else profile?.providerId,
            onProviderChange = state::selectRecognition, onLanguageChange = onLanguageChange,
            uploadNotice = "伴读和对话按需自动转写无字幕视频。音频会上传到所选平台，可能产生费用。"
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
