package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ProviderFamily
import kotlinx.coroutines.*
import platform.Foundation.NSUserDefaults

@Composable
internal fun AppleProviderSettings(
    entry: VideoEntry, family: ProviderFamily, page: MutableState<ProviderPanelState?>, onChanged: () -> Unit
) {
    require(family != ProviderFamily.SEARCH)
    val vault = remember(entry, family) { entry.models(family == ProviderFamily.ASR) }
    val changed by rememberUpdatedState(onChanged)
    AppleProviderDirectory(page, load = { reader ->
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
    page: MutableState<T?>, load: suspend (CoreReader) -> T, content: @Composable (T) -> Unit
) {
    ProviderDirectory(page, load = {
        val thread = newSingleThreadContext("BiliScript-ProviderSettings")
        val source = PublicVideo()
        val reader = CoreReader(thread, source, ::installAppleBindings)
        try {
            load(reader)
        } finally {
            source.close()
            try {
                withContext(NonCancellable) { reader.close() }
            } finally {
                thread.close()
            }
        }
    }, content = content)
}
