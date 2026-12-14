package com.biliscript.android.ui.navigation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import com.biliscript.android.store.ReaderStore

internal typealias ReaderScreenSlot = @Composable (
    route: ReaderRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) -> Unit

internal typealias SettingsScreenSlot = @Composable (
    route: SettingsRoute,
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenProviderEditor: (family: String, providerId: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) -> Unit

internal typealias ProviderEditorScreenSlot = @Composable (
    route: ProviderEditorRoute,
    store: ReaderStore,
    onBack: () -> Unit
) -> Unit

internal typealias AuthLoginScreenSlot = @Composable (
    store: ReaderStore,
    onBack: () -> Unit
) -> Unit

internal typealias OnboardingAccountSlot = @Composable (
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit
) -> Unit

internal typealias SettingsAccountSlot = @Composable (
    store: ReaderStore,
    onOpenAuthLogin: () -> Unit
) -> Unit

internal typealias HomePersonalLibrarySlot = @Composable (
    store: ReaderStore,
    onOpenVideo: (input: String) -> Unit,
    onOpenOfficialLibrary: (page: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) -> Unit

internal val LocalRequestNotificationPermission = staticCompositionLocalOf<() -> Unit> { {} }

/**
 * Pluggable screen and section slots with working defaults so downstream feature worktrees
 * (#236 reader workspace, #237 settings center, #203 Bilibili auth & personal library)
 * can attach independently without modifying core navigation or home/onboarding screens.
 */
internal object FeatureSlots {
    @Volatile
    var readerScreen: ReaderScreenSlot = { route, store, onBack, onOpenSettings, onOpenAuthLogin ->
        DefaultReaderScreen(
            route = route,
            store = store,
            onBack = onBack,
            onOpenSettings = onOpenSettings,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }

    @Volatile
    var settingsScreen: SettingsScreenSlot = { route, store, onBack, onOpenProviderEditor, onOpenAuthLogin ->
        DefaultSettingsScreen(
            route = route,
            store = store,
            onBack = onBack,
            onOpenProviderEditor = onOpenProviderEditor,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }

    @Volatile
    var providerEditorScreen: ProviderEditorScreenSlot = { route, store, onBack ->
        DefaultProviderEditorScreen(
            route = route,
            store = store,
            onBack = onBack
        )
    }

    @Volatile
    var authLoginScreen: AuthLoginScreenSlot = { store, onBack ->
        DefaultAuthLoginScreen(
            store = store,
            onBack = onBack
        )
    }

    @Volatile
    var onboardingAccountSlot: OnboardingAccountSlot = { store, onOpenAuthLogin ->
        DefaultOnboardingAccountSlot(
            store = store,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }

    @Volatile
    var settingsAccountSlot: SettingsAccountSlot = { store, onOpenAuthLogin ->
        DefaultSettingsAccountSlot(
            store = store,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }

    @Volatile
    var homePersonalLibrarySlot: HomePersonalLibrarySlot = { store, onOpenVideo, onOpenOfficialLibrary, onOpenAuthLogin ->
        DefaultHomePersonalLibrarySlot(
            store = store,
            onOpenVideo = onOpenVideo,
            onOpenOfficialLibrary = onOpenOfficialLibrary,
            onOpenAuthLogin = onOpenAuthLogin
        )
    }

    internal fun resetDefaults() {
        readerScreen = { route, store, onBack, onOpenSettings, onOpenAuthLogin ->
            DefaultReaderScreen(route, store, onBack, onOpenSettings, onOpenAuthLogin)
        }
        settingsScreen = { route, store, onBack, onOpenProviderEditor, onOpenAuthLogin ->
            DefaultSettingsScreen(route, store, onBack, onOpenProviderEditor, onOpenAuthLogin)
        }
        providerEditorScreen = { route, store, onBack ->
            DefaultProviderEditorScreen(route, store, onBack)
        }
        authLoginScreen = { store, onBack ->
            DefaultAuthLoginScreen(store, onBack)
        }
        onboardingAccountSlot = { store, onOpenAuthLogin ->
            DefaultOnboardingAccountSlot(store, onOpenAuthLogin)
        }
        settingsAccountSlot = { store, onOpenAuthLogin ->
            DefaultSettingsAccountSlot(store, onOpenAuthLogin)
        }
        homePersonalLibrarySlot = { store, onOpenVideo, onOpenOfficialLibrary, onOpenAuthLogin ->
            DefaultHomePersonalLibrarySlot(store, onOpenVideo, onOpenOfficialLibrary, onOpenAuthLogin)
        }
    }
}
