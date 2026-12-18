package com.biliscript.android.ui.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.biliVerticalScroll
import kotlinx.coroutines.launch

@Composable
internal fun OnboardingScreen(
    store: ReaderStore,
    onCompleted: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
    var completing by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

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

    Surface(
        modifier = Modifier.fillMaxSize().testTag("onboarding_screen"),
        color = colors.canvas
    ) {
        Column(
            modifier = Modifier
                .safeDrawingPadding()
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
                text = "用字幕总结 B 站视频",
                style = MaterialTheme.typography.headlineMedium,
                color = colors.textPrimary
            )
            Text(
                text = "在首页粘贴视频链接，或在 B 站分享视频时选择 BiliScript。",
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textSecondary
            )
            Text(
                text = "无需登录 B 站或填写密钥，就能把公开字幕和总结提示词分享给你选择的 AI App。",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
            BiliPrimaryButton(
                text = "开始使用",
                onClick = ::finishOnboarding,
                busy = completing,
                modifier = Modifier.fillMaxWidth().testTag("onboarding_finish_button")
            )
            errorMessage?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = colors.danger)
            }
        }
    }
}
