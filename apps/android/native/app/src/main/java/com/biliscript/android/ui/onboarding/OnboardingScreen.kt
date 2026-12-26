package com.biliscript.android.ui.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.settings.SettingsEntryRow
import com.biliscript.android.ui.settings.SettingsRowDivider
import com.biliscript.android.ui.theme.BiliMenuTextIndent
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.biliVerticalScroll
import kotlinx.coroutines.launch

@Composable
internal fun OnboardingScreen(
    store: ReaderStore,
    onOpenAiProvider: (String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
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

    Surface(
        modifier = Modifier.fillMaxSize().testTag("onboarding_screen"),
        color = colors.canvas
    ) {
        Column(
            modifier = Modifier
                .safeDrawingPadding()
                .wrapContentWidth()
                .widthIn(max = 480.dp)
                .biliVerticalScroll()
                .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.section),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section, Alignment.CenterVertically)
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = "用字幕总结 B 站视频",
                    style = MaterialTheme.typography.displaySmall,
                    color = colors.textPrimary,
                    textAlign = TextAlign.Center
                )
                Text(
                    text = "粘贴视频链接，或从 B 站分享给 BiliScript。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    textAlign = TextAlign.Center
                )
            }
            BiliSurfaceCard(contentPadding = PaddingValues(0.dp)) {
                SettingsEntryRow(
                    icon = R.drawable.ms_auto_awesome,
                    title = "配置 AI · API Key",
                    subtitle = "",
                    statusText = when {
                        configured -> "已配置"
                        providers.isNotEmpty() -> "待完善"
                        else -> ""
                    },
                    enabled = !completing && !loadingPreset,
                    onClick = ::openAiProvider
                )
                SettingsRowDivider()
                if (account is AuthAccountState.Authenticated) {
                    Row(
                        modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp)
                            .padding(start = BiliMenuTextIndent, end = BiliScriptSpacing.group),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text("B 站账号", style = BiliScriptTheme.typography.emphasizedBody)
                        BiliStatusDot(label = "已登录", tone = BiliStatusTone.SUCCESS)
                    }
                } else {
                    SettingsEntryRow(
                        icon = R.drawable.ms_person,
                        title = "登录 B 站",
                        subtitle = "",
                        enabled = !completing && !loadingPreset,
                        onClick = onOpenAuthLogin
                    )
                }
            }
            BiliPrimaryButton(
                text = if (configured) "在应用内开始" else "直接开始",
                onClick = ::finishOnboarding,
                enabled = !loadingPreset,
                busy = completing,
                modifier = Modifier.fillMaxWidth().testTag("onboarding_finish_button")
            )
            errorMessage?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger, textAlign = TextAlign.Center)
            }
        }
    }
}
