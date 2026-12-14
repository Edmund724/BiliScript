package com.biliscript.android.ui.settings

import com.biliscript.android.ui.navigation.FeatureSlots

internal fun registerSettingsFeature() {
    FeatureSlots.settingsScreen = { route, store, onBack, onOpenProviderEditor, onOpenAuthLogin ->
        SettingsScreen(
            route = route,
            store = store,
            onBack = onBack,
            onOpenProviderEditor = onOpenProviderEditor,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }
    FeatureSlots.providerEditorScreen = { route, store, onBack ->
        ProviderEditorScreen(
            route = route,
            store = store,
            onBack = onBack
        )
    }
}
