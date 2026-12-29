package com.biliscript.mobile.onboarding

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
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSegmentedListItem
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.MaterialReadOnlyListItem
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliCanvasMist
import com.biliscript.mobile.theme.biliVerticalScroll

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun OnboardingContent(
    configured: Boolean,
    hasProviders: Boolean,
    loggedIn: Boolean,
    loadingPreset: Boolean,
    completing: Boolean,
    errorMessage: String?,
    onOpenAiProvider: () -> Unit,
    onOpenAuthLogin: () -> Unit,
    onFinish: () -> Unit,
    appIcon: @Composable (Modifier) -> Unit
) {
    val colors = BiliScriptTheme.colors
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
                appIcon(Modifier.padding(bottom = BiliScriptSpacing.related))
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
                    onClick = onOpenAiProvider,
                    enabled = !completing && !loadingPreset,
                    modifier = Modifier.semantics { if (loadingPreset) stateDescription = "正在读取 AI 平台列表" },
                    subtitle = when {
                        configured -> "已配置"
                        hasProviders -> "待完善"
                        else -> ""
                    },
                    leadingContent = { Icon(ReaderIcons.autoAwesome, null) }
                ) {
                    if (loadingPreset) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(ReaderIcons.keyboardArrowRight, null)
                    }
                }
                val accountIcon: @Composable () -> Unit = { Icon(ReaderIcons.person, null) }
                if (loggedIn) {
                    MaterialReadOnlyListItem(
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
                        Icon(ReaderIcons.keyboardArrowRight, null)
                    }
                }
            }
            BiliPrimaryButton(
                text = if (configured) "在应用内开始" else "直接开始",
                onClick = onFinish,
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
