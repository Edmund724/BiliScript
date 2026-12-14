package com.biliscript.android.ui.auth

import com.biliscript.android.HttpNetwork
import com.biliscript.android.NativeHttp
import com.biliscript.android.ReaderHost
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.registerAuthCommands
import com.biliscript.android.ui.home.PersonalLibrarySection
import com.biliscript.android.ui.navigation.FeatureSlots

internal fun registerAuthFeature(
    authManager: BiliAuthManager,
    host: ReaderHost? = null,
    authHttp: NativeHttp? = null
) {
    HttpNetwork.defaultAuthCookies = { authManager.currentAuthCookies() }
    HttpNetwork.defaultBeforeBiliRequest = { authManager.ensureSessionFresh() }

    if (host != null) {
        host.registerAuthCommands(authManager.appContext, authHttp ?: NativeHttp())
    }

    FeatureSlots.authLoginScreen = { store, onBack ->
        BiliAuthLoginScreen(
            store = store,
            authManager = authManager,
            onBack = onBack
        )
    }
    FeatureSlots.onboardingAccountSlot = { store, onOpenAuthLogin ->
        AccountStatusCard(
            store = store,
            authManager = authManager,
            onOpenAuthLogin = onOpenAuthLogin,
            compact = true
        )
    }
    FeatureSlots.settingsAccountSlot = { store, onOpenAuthLogin ->
        AccountStatusCard(
            store = store,
            authManager = authManager,
            onOpenAuthLogin = onOpenAuthLogin,
            compact = false
        )
    }
    FeatureSlots.homePersonalLibrarySlot = { store, onOpenVideo, onOpenOfficialLibrary, onOpenAuthLogin ->
        PersonalLibrarySection(
            store = store,
            authManager = authManager,
            onOpenVideo = onOpenVideo,
            onOpenOfficialLibrary = onOpenOfficialLibrary,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }
}

internal fun resetAuthFeature() {
    HttpNetwork.defaultAuthCookies = null
    HttpNetwork.defaultBeforeBiliRequest = null
    FeatureSlots.resetDefaults()
}
