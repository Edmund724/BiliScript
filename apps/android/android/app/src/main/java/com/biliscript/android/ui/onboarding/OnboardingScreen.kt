package com.biliscript.android.ui.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.biliVerticalScroll
import kotlinx.coroutines.launch

@Composable
internal fun OnboardingScreen(
    store: ReaderStore,
    onCompleted: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val settings by store.settings.collectAsState()
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var providers by remember { mutableStateOf<List<ProviderItem>>(emptyList()) }
    var preset by remember { mutableStateOf<ProviderItem?>(null) }
    var completing by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(store, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            providers = store.listProviders(ProviderFamily.AI).getOrNull().orEmpty()
            preset = store.listPresets(ProviderFamily.AI).getOrNull()?.firstOrNull()
        }
    }

    fun finishOnboarding() {
        if (completing) return
        completing = true
        errorMessage = null
        scope.launch {
            store.completeOnboarding().onSuccess {
                onCompleted()
            }.onFailure { error ->
                completing = false
                errorMessage = error.message?.takeIf { it.isNotBlank() } ?: "无法保存引导状态，请重试。"
            }
        }
    }

    val configured = isAiProviderConfigured(providers, settings)
    val recommended = preset?.takeIf { providers.isEmpty() }
    Surface(
        modifier = Modifier.fillMaxSize().testTag("onboarding_screen"),
        color = colors.canvas
    ) {
        Column(
            modifier = Modifier
                .statusBarsPadding()
                .navigationBarsPadding()
                .biliVerticalScroll()
                .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.group),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group, Alignment.CenterVertically)
        ) {
            Text(
                text = "BiliScript",
                style = MaterialTheme.typography.labelLarge,
                color = colors.tintedAccentText
            )
            Text(
                text = if (configured) "已配置视频总结" else "用 AI 总结视频",
                style = MaterialTheme.typography.headlineMedium,
                color = colors.textPrimary
            )
            Text(
                text = if (configured) {
                    "粘贴 B 站链接，或在 B 站分享视频时选择 BiliScript。"
                } else {
                    "默认将字幕和提示词分享给你选择的 AI App，无需 API Key。要在 BiliScript 内总结和提问，可从电脑迁移或手动填写密钥。"
                },
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary
            )
            if (settings.autoGenerateOverview) {
                Text(
                    text = "配置后，在应用内打开视频会自动将字幕发给所选平台生成总结，可能产生费用。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
            }
            if (configured) {
                BiliPrimaryButton(
                    text = "开始使用",
                    onClick = ::finishOnboarding,
                    busy = completing,
                    modifier = Modifier.fillMaxWidth().testTag("onboarding_finish_button")
                )
            } else {
                BiliPrimaryButton(
                    text = "从电脑迁移",
                    onClick = { onOpenSettings(SettingsSection.TRANSFER.wireKey) },
                    enabled = !completing,
                    modifier = Modifier.fillMaxWidth().testTag("onboarding_open_transfer_button")
                )
                BiliSecondaryButton(
                    text = if (providers.isEmpty()) "手动填写 API Key" else "继续配置 AI 平台",
                    onClick = {
                        val group = recommended?.let { PRESET_ROUTE_PREFIX + it.id }
                        onOpenSettings(group ?: SettingsSection.AI_PROVIDERS.wireKey)
                    },
                    enabled = !completing,
                    modifier = Modifier.fillMaxWidth().testTag("onboarding_open_ai_button")
                )
                if (recommended != null) {
                    Text(
                        text = "推荐使用 ${recommended.name}，也可选择其他平台。",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
                BiliSecondaryButton(
                    text = "暂不配置",
                    onClick = ::finishOnboarding,
                    busy = completing,
                    modifier = Modifier.align(Alignment.CenterHorizontally).testTag("onboarding_skip_button")
                )
            }
            errorMessage?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger)
            }
        }
    }
}
