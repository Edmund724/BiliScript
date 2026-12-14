package com.biliscript.android.ui.reader

import com.biliscript.android.ui.navigation.FeatureSlots

internal fun registerReaderFeature() {
    FeatureSlots.readerScreen = { route, store, onBack, onOpenSettings, onOpenAuthLogin ->
        ReaderWorkspaceScreen(
            route = route,
            store = store,
            onBack = onBack,
            onOpenSettings = onOpenSettings,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }
}
