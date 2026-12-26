package com.biliscript.android.ui.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.isAiProviderConfigured
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.settings.PRESET_ROUTE_PREFIX
import com.biliscript.android.ui.theme.BiliAppIcon
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSegmentedListItem
import com.biliscript.android.ui.theme.biliCanvasMist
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
                .biliCanvasMist()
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
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliAppIcon(Modifier.padding(bottom = BiliScriptSpacing.related))
                FlowRow(
                    modifier = Modifier.semantics(mergeDescendants = true) { heading() },
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related, Alignment.CenterHorizontally)
                ) {
                    val titleStyle = MaterialTheme.typography.displaySmall
                    Text("用字幕总结", style = titleStyle, color = colors.textPrimary)
                    Text("B 站视频", style = titleStyle, color = colors.textPrimary)
                }
                Text(
                    text = "粘贴视频链接，或从 B 站分享给 BiliScript。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    textAlign = TextAlign.Center
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
                BiliSegmentedListItem(
                    index = 0,
                    count = 2,
                    title = "配置 AI · API Key",
                    onClick = ::openAiProvider,
                    enabled = !completing && !loadingPreset,
                    modifier = Modifier.semantics { if (loadingPreset) stateDescription = "正在读取 AI 平台列表" },
                    subtitle = when {
                        configured -> "已配置"
                        providers.isNotEmpty() -> "待完善"
                        else -> ""
                    },
                    leadingContent = { Icon(painterResource(R.drawable.ms_auto_awesome), null) }
                ) {
                    if (loadingPreset) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(painterResource(R.drawable.ms_keyboard_arrow_right), null)
                    }
                }
                val accountIcon: @Composable () -> Unit = { Icon(painterResource(R.drawable.ms_person), null) }
                if (account is AuthAccountState.Authenticated) {
                    SegmentedListItem(
                        shapes = ListItemDefaults.segmentedShapes(1, 2),
                        colors = ListItemDefaults.segmentedColors(
                            containerColor = colors.card,
                            leadingContentColor = colors.tintedAccentText
                        ),
                        leadingContent = accountIcon,
                        trailingContent = { BiliStatusDot(label = "已登录", tone = BiliStatusTone.SUCCESS) }
                    ) {
                        Text("B 站账号", style = MaterialTheme.typography.bodyLargeEmphasized)
                    }
                } else {
                    BiliSegmentedListItem(
                        index = 1,
                        count = 2,
                        title = "登录 B 站",
                        enabled = !completing && !loadingPreset,
                        leadingContent = accountIcon,
                        onClick = onOpenAuthLogin
                    ) {
                        Icon(painterResource(R.drawable.ms_keyboard_arrow_right), null)
                    }
                }
            }
            BiliPrimaryButton(
                text = if (configured) "在应用内开始" else "直接开始",
                onClick = ::finishOnboarding,
                enabled = !loadingPreset,
                busy = completing,
                minHeight = ButtonDefaults.MediumContainerHeight,
                modifier = Modifier.fillMaxWidth().testTag("onboarding_finish_button")
            )
            errorMessage?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger, textAlign = TextAlign.Center)
            }
        }
    }
}
