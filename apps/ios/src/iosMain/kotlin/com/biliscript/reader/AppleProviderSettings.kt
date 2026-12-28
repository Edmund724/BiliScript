package com.biliscript.reader

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.*
import platform.Foundation.NSUserDefaults

@Composable
internal fun AppleProviderSettings(entry: VideoEntry, family: ProviderFamily, onChanged: () -> Unit) {
    require(family != ProviderFamily.SEARCH)
    val vault = remember(entry, family) { entry.models(family == ProviderFamily.ASR) }
    val changed by rememberUpdatedState(onChanged)
    AppleProviderDirectory(vault, family, load = { reader ->
        val catalog = reader.readModelCatalog(family)
        ProviderPanelState(family, vault, checkNotNull(vault.readModels()), catalog) { changed() }
    }) { state ->
        val preferences = NSUserDefaults.standardUserDefaults
        var language by remember(state.saved) {
            mutableStateOf(preferences.stringForKey(ASR_LANGUAGE) ?: "auto")
        }
        ProviderPanel(state, language) {
            language = it
            preferences.setObject(it, forKey = ASR_LANGUAGE)
            changed()
        }
    }
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
@Composable
internal fun <T : ProviderPanelState> AppleProviderDirectory(
    vault: ModelVault, family: ProviderFamily, load: suspend (CoreReader) -> T, content: @Composable (T) -> Unit
) {
    var panel by remember(vault, family) { mutableStateOf<T?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(vault, family, attempt) {
        failed = false
        val thread = newSingleThreadContext("BiliScript-ProviderSettings")
        val source = PublicVideo()
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            panel = load(reader)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        } finally {
            source.close()
            try {
                withContext(NonCancellable) { reader.close() }
            } finally {
                thread.close()
            }
        }
    }
    val state = panel
    if (state == null) {
        if (failed) {
            Text("无法读取平台配置，请解锁设备后重试。", color = BiliScriptTheme.colors.danger)
            BiliSecondaryButton("重试", { attempt++ })
        } else CircularProgressIndicator()
        return
    }
    content(state)
    state.error?.let { Text(it, color = BiliScriptTheme.colors.danger) }
    state.editor?.let { selection ->
        AppleProviderDialog(state.saved, selection.position, vault, family, selection.presetId, preserveSelection = true,
            onSaved = { state.closeEditor(true) }, onClose = { state.closeEditor(false) })
    }
}
