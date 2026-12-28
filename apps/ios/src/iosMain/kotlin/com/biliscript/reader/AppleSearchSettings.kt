package com.biliscript.reader

import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import kotlinx.coroutines.*

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
@Composable
internal fun AppleSearchSettings(
    entry: SearchEntry, onChanged: () -> Unit, content: @Composable (SearchPanelState) -> Unit
) {
    val vault = remember(entry) { entry.searchServices() }
    val changed by rememberUpdatedState(onChanged)
    var panel by remember(vault) { mutableStateOf<SearchPanelState?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(vault, attempt) {
        failed = false
        val thread = newSingleThreadContext("BiliScript-SearchSettings")
        val source = PublicVideo()
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            panel = reader.searchPanel(vault) { changed() }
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
            Text("无法读取搜索配置，请解锁设备后重试。", color = BiliScriptTheme.colors.danger)
            BiliSecondaryButton("重试", { attempt++ })
        } else CircularProgressIndicator()
        return
    }
    content(state)
    SearchConsent(state)
    state.editor?.let { selection ->
        AppleProviderDialog(state.saved, selection.position, vault, ProviderFamily.SEARCH, selection.presetId,
            onSaved = { state.closeEditor(true) }, onClose = { state.closeEditor(false) })
    }
}
