package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.settings.ProviderFamily

@Composable
internal fun AppleSearchSettings(
    entry: SearchEntry, onChanged: () -> Unit, content: @Composable (SearchPanelState) -> Unit
) {
    val vault = remember(entry) { entry.searchServices() }
    val changed by rememberUpdatedState(onChanged)
    AppleProviderDirectory(vault, ProviderFamily.SEARCH, load = { reader ->
        reader.searchPanel(vault) { changed() }
    }) { panel ->
        content(panel)
        SearchConsent(panel)
    }
}
