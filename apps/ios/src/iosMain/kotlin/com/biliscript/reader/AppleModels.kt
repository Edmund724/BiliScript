package com.biliscript.reader

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
import platform.Foundation.NSUserDefaults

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

internal enum class ModelPurpose(val transcription: Boolean) {
    CHAT(false), SPEECH(true), TRANSCRIBE(true)
}

@Composable
internal fun ModelSettings(
    vault: ModelVault, purpose: ModelPurpose, onSaved: (ChatModel?) -> Unit, onClose: () -> Unit
) {
    val uploading = purpose == ModelPurpose.TRANSCRIBE
    val family = if (purpose.transcription) ProviderFamily.ASR else ProviderFamily.AI
    var records by remember(vault) { mutableStateOf(vault.readModels()) }
    val saved = records
    var editing by remember(vault) { mutableStateOf<Int?>(if (saved?.items?.isEmpty() == true) -1 else null) }
    var pending by remember { mutableStateOf<Int?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val title = if (purpose.transcription) "语音转写" else "模型设置"
    val colors = BiliScriptTheme.colors
    val stale = "平台设置已更改或钥匙串不可用，请解锁设备并重新打开设置。"
    val index = editing
    if (saved != null && index != null) {
        AppleProviderDialog(saved, index, vault, family, onSaved = {
            if (!uploading) onSaved(it) else {
                records = vault.readModels()
                editing = null
            }
        }) {
            if (saved.items.isEmpty()) onClose() else editing = null
        }
        return
    }
    AppleSettingsSheet(title, onClose) {
        if (saved == null) {
            Text("无法读取钥匙串，请解锁设备后重试。", color = colors.danger)
            return@AppleSettingsSheet
        }
        if (uploading && saved.current != null) {
            BiliPrimaryButton(
                "使用当前平台转写", { pending = saved.selected },
                Modifier.fillMaxWidth().testTag("transcribe-current")
            )
        }
        ModelAccounts(
            items = saved.items.map {
                val name = if (it.name.isBlank() || it.name == it.providerName) it.providerName else it.providerName + " · " + it.name
                ModelAccount(name, it.baseUrl, it.presetId, it.enabled)
            },
            selected = saved.selected,
            onSelect = {
                if (uploading) pending = it
                else if (vault.selectModel(it)) onSaved(vault.readModels()?.current)
                else error = stale
            },
            onEdit = { editing = it },
            onAdd = { editing = -1 }
        )
        error?.let { Text(it, color = colors.danger) }

        pending?.let { position ->
            val service = saved.items[position]
            val cost = if (service.baseUrl.trimEnd('/') == "https://api.siliconflow.cn/v1" ||
                service.presetId == SILICONFLOW_ASR_PRESET_ID) SILICONFLOW_ASR_PRESET_NOTE else "可能产生费用。"
            BiliConfirmDialog(
                title = "上传当前分 P 的音频？",
                message = "音频将分段上传至 " + service.providerName + "（" + service.baseUrl + "）进行转写。" + cost,
                confirmLabel = "确认上传并转写",
                confirmModifier = Modifier.testTag("confirm-transcription"),
                onDismiss = { pending = null },
                onConfirm = {
                    pending = null
                    val fresh = vault.readModels()
                    val requested = RecognitionSnapshot(service, saved.references)
                    if (fresh == null || !requested.matches(RecognitionSnapshot(fresh.items.getOrNull(position), fresh.references)) ||
                        (position != fresh.selected && !vault.selectModel(position))) {
                        error = stale
                    } else {
                        onSaved(service)
                    }
                }
            )
        }
    }
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
@Composable
internal fun AppleProviderDialog(
    saved: SavedModels, index: Int, vault: ModelVault, family: ProviderFamily, initialPresetId: String = "custom",
    onSaved: (ChatModel?) -> Unit, onClose: () -> Unit
) {
    var editor by remember { mutableStateOf<Pair<CoreReader, ModelCatalog>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        val thread = newSingleThreadContext("BiliScript-ProviderEditor")
        val source = PublicVideo()
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            editor = reader to reader.readModelCatalog(family)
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
        AppleSettingsSheet(when (family) {
            ProviderFamily.AI -> "模型设置"
            ProviderFamily.ASR -> "语音转写"
            ProviderFamily.SEARCH -> "联网搜索"
        }, onClose) {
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
                        val snapshot = if (family == ProviderFamily.ASR) RecognitionSnapshot(model, saved.references) else null
                        val active = ModelProbe(model, list, approved, snapshot, family == ProviderFamily.SEARCH) {
                            continuation.resume(it)
                        }
                        continuation.invokeOnCancellation { active.cancel() }
                    }
                },
                family = family,
                references = saved.references,
                recognitionLanguage = NSUserDefaults.standardUserDefaults.stringForKey(ASR_LANGUAGE) ?: "auto",
                onLanguageSaved = { NSUserDefaults.standardUserDefaults.setObject(it, forKey = ASR_LANGUAGE) },
                initialPresetId = initialPresetId
            )
        }
    }
}
