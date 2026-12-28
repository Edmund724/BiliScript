package com.biliscript.android.ui.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.theme.BiliAppIcon
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.onboarding.OnboardingContent
import kotlinx.coroutines.launch

@Composable
internal fun OnboardingScreen(
    store: ReaderStore,
    onOpenAiProvider: (String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val settings by store.settings.collectAsState()
    val providers by store.aiProviders.collectAsState()
    val account by store.accountState.collectAsState()
    val configured = isAiProviderConfigured(providers, settings)
    var loadingPreset by remember { mutableStateOf(false) }
    var completing by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    fun openAiProvider() {
        if (loadingPreset || completing) return
        errorMessage = null
        val existing = providers.firstOrNull { it.id == settings.defaultModel } ?: providers.firstOrNull()
        if (existing != null) {
            onOpenAiProvider(existing.id)
            return
        }
        loadingPreset = true
        scope.launch {
            val preset = store.listPresets(ProviderFamily.AI).getOrNull()?.firstOrNull()
            loadingPreset = false
            if (preset == null) {
                errorMessage = "无法读取 AI 平台列表，请重试或直接开始。"
                return@launch
            }
            onOpenAiProvider("$PRESET_ROUTE_PREFIX${preset.id}")
        }
    }

    fun finishOnboarding() {
        if (completing || loadingPreset) return
        completing = true
        errorMessage = null
        scope.launch {
            store.completeOnboarding().onFailure {
                completing = false
                errorMessage = "无法保存引导设置，请检查设备存储空间后重试。"
            }
        }
    }

    OnboardingContent(
        configured = configured,
        hasProviders = providers.isNotEmpty(),
        loggedIn = account is AuthAccountState.Authenticated,
        loadingPreset = loadingPreset,
        completing = completing,
        errorMessage = errorMessage,
        onOpenAiProvider = ::openAiProvider,
        onOpenAuthLogin = onOpenAuthLogin,
        onFinish = ::finishOnboarding,
        appIcon = { BiliAppIcon(it) }
    )
}
