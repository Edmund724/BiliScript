package com.biliscript.reader

import androidx.compose.runtime.*

@Composable
internal fun AppleSearchSettings(
    entry: SearchEntry, page: MutableState<SearchPanelState?>, onChanged: () -> Unit,
    content: @Composable (SearchPanelState) -> Unit
) {
    val vault = remember(entry) { entry.searchServices() }
    val changed by rememberUpdatedState(onChanged)
    AppleProviderDirectory(page, load = { reader ->
        reader.searchPanel(vault) { changed() }
    }) { panel ->
        content(panel)
        SearchConsent(panel)
    }
}
