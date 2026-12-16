package com.biliscript.android.ui.onboarding

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.AccountStatusCard
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.editorialQuoteStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val TOTAL_STEPS = 3

@Composable
internal fun OnboardingScreen(
    store: ReaderStore,
    onCompleted: () -> Unit,
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val settings by store.settings.collectAsState()
    val scope = rememberCoroutineScope()

    var currentStep by rememberSaveable { mutableIntStateOf(0) }
    var completing by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    BackHandler(enabled = currentStep > 0 && !completing) {
        currentStep = (currentStep - 1).coerceAtLeast(0)
    }

    fun finishOnboarding() {
        if (completing) return
        completing = true
        errorMessage = null
        scope.launch {
            val result = store.completeOnboarding()
            completing = false
            result.onSuccess {
                onCompleted()
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "无法保存引导状态，请重试。"
            }
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("onboarding_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Top bar with tabular step indicator and Skip button
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "${currentStep + 1} / $TOTAL_STEPS",
                        style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                        color = colors.textSecondary,
                        modifier = Modifier.testTag("onboarding_step_indicator")
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(
                                enabled = !completing,
                                role = Role.Button,
                                onClick = ::finishOnboarding
                            )
                            .padding(horizontal = BiliScriptSpacing.item)
                            .testTag("onboarding_skip_button")
                    ) {
                        Text(
                            text = "跳过",
                            style = MaterialTheme.typography.labelLarge,
                            color = if (completing) colors.textFaint else colors.textSecondary
                        )
                    }
                }
                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    repeat(TOTAL_STEPS) { index ->
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(3.dp)
                                .clip(RoundedCornerShape(BiliScriptRadius.pill))
                                .background(if (index <= currentStep) colors.accent else colors.surface3)
                        )
                    }
                }
            }

            // Step content
            AnimatedContent(
                targetState = currentStep,
                transitionSpec = {
                    val forward = targetState > initialState
                    val slideOffset: (Int) -> Int = { width -> if (forward) width / 10 else -width / 10 }
                    (fadeIn(tween(180)) + slideInHorizontally(tween(220), slideOffset)) togetherWith
                        (fadeOut(tween(140)) + slideOutHorizontally(tween(180)) { -slideOffset(it) })
                },
                label = "onboarding_step",
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) { step ->
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.item),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
                ) {
                    when (step) {
                        0 -> AppearanceStep(
                            themeMode = settings.readerTheme,
                            palette = settings.readerPalette,
                            fontSizeScale = settings.readerFontSizeScale,
                            onSelectTheme = { mode ->
                                scope.launch {
                                    store.updateSettings(JSONObject().put("readerTheme", mode.wireValue))
                                }
                            },
                            onSelectPalette = { palette ->
                                scope.launch {
                                    store.updateSettings(JSONObject().put("readerPalette", palette.wireValue))
                                }
                            }
                        )
                        1 -> AccountAndServicesStep(
                            store = store,
                            onOpenSettings = onOpenSettings,
                            onOpenAuthLogin = onOpenAuthLogin
                        )
                        else -> ReadingWaysStep()
                    }
                }
            }

            if (errorMessage != null) {
                Text(
                    text = errorMessage.orEmpty(),
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.danger,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                )
            }

            // Bottom action bar cleanly integrated on canvas
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.item),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (currentStep > 0) {
                    BiliSecondaryButton(
                        text = "上一步",
                        onClick = { currentStep = (currentStep - 1).coerceAtLeast(0) },
                        enabled = !completing,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("onboarding_prev_button")
                    )
                }
                if (currentStep < TOTAL_STEPS - 1) {
                    BiliPrimaryButton(
                        text = "下一步",
                        onClick = { currentStep = (currentStep + 1).coerceAtMost(TOTAL_STEPS - 1) },
                        enabled = !completing,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("onboarding_next_button")
                    )
                } else {
                    BiliPrimaryButton(
                        text = "开始使用",
                        onClick = ::finishOnboarding,
                        busy = completing,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("onboarding_finish_button")
                    )
                }
            }
        }
    }
}

@Composable
private fun AppearanceStep(
    themeMode: ReaderThemeMode,
    palette: ReaderPalette,
    fontSizeScale: Int,
    onSelectTheme: (ReaderThemeMode) -> Unit,
    onSelectPalette: (ReaderPalette) -> Unit
) {
    val colors = BiliScriptTheme.colors

    Text(
        text = "外观与排版",
        style = MaterialTheme.typography.headlineMedium,
        color = colors.textPrimary
    )

    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = "明暗模式",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        BiliSegmentedControl(
            options = listOf(
                BiliSegmentOption(ReaderThemeMode.SYSTEM, "跟随系统"),
                BiliSegmentOption(ReaderThemeMode.LIGHT, "浅色"),
                BiliSegmentOption(ReaderThemeMode.DARK, "深色")
            ),
            selected = themeMode,
            onSelect = onSelectTheme,
            modifier = Modifier.testTag("onboarding_theme_control")
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.group))
        Text(
            text = "外观色板",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        BiliSegmentedControl(
            options = listOf(
                BiliSegmentOption(ReaderPalette.FLYME, "Flyme"),
                BiliSegmentOption(ReaderPalette.EDITORIAL, "Editorial")
            ),
            selected = palette,
            onSelect = onSelectPalette,
            modifier = Modifier.testTag("onboarding_palette_control")
        )
    }

    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("onboarding_preview_card")
    ) {
        Text(
            text = "排版预览",
            style = MaterialTheme.typography.titleSmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        Text(
            text = "长视频结构化伴读",
            style = MaterialTheme.typography.titleLarge,
            color = colors.textPrimary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        Text(
            text = "在关键节点回到原片，将口语内容整理为可检索的章节与笔记。",
            style = editorialQuoteStyle(palette, fontSizeScale),
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "04:12",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.timeAccent
            )
            BiliStatusDot(label = "字幕就绪", tone = BiliStatusTone.SUCCESS)
        }
    }
}

@Composable
private fun AccountAndServicesStep(
    store: ReaderStore,
    onOpenSettings: (initialGroup: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    Text(
        text = "账号与服务",
        style = MaterialTheme.typography.headlineMedium,
        color = colors.textPrimary
    )

    AccountStatusCard(
        store = store,
        onOpenAuthLogin = onOpenAuthLogin,
        compact = true
    )

    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        BiliSectionHeader(title = "模型与扩展服务")
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        Text(
            text = "阅读公开字幕无需配置。AI 和语音服务可稍后在「设置」中添加。",
            style = MaterialTheme.typography.bodyMedium,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            BiliSecondaryButton(
                text = "AI 模型",
                onClick = { onOpenSettings(SettingsSection.AI_PROVIDERS.wireKey) },
                modifier = Modifier.weight(1f).testTag("onboarding_open_ai_button")
            )
            BiliSecondaryButton(
                text = "语音转写",
                onClick = { onOpenSettings(SettingsSection.VOICE_SEARCH.wireKey) },
                modifier = Modifier.weight(1f).testTag("onboarding_open_voice_button")
            )
        }
    }
}

@Composable
private fun ReadingWaysStep() {
    val colors = BiliScriptTheme.colors

    Text(
        text = "伴读方式",
        style = MaterialTheme.typography.headlineMedium,
        color = colors.textPrimary
    )

    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
        ReadingWayRow(
            icon = Icons.Outlined.ContentPaste,
            title = "伴读解析",
            description = "在「伴读」页输入或粘贴 B 站链接、短链或 BV/av 号，或从最近伴读继续阅读。"
        )
        HorizontalDivider(
            color = colors.divider,
            thickness = 0.5.dp,
            modifier = Modifier.padding(vertical = BiliScriptSpacing.item)
        )
        ReadingWayRow(
            icon = Icons.Outlined.ChatBubbleOutline,
            title = "对话提问与工具",
            description = "在「对话」页直接提问，可联动搜索视频、查看片单与检索字幕。"
        )
        HorizontalDivider(
            color = colors.divider,
            thickness = 0.5.dp,
            modifier = Modifier.padding(vertical = BiliScriptSpacing.item)
        )
        ReadingWayRow(
            icon = Icons.Outlined.BookmarkBorder,
            title = "我的片单与观看历史",
            description = "在「我」页登录 B 站，浏览历史记录、我的收藏与稍后再看并直接打开伴读。"
        )
        HorizontalDivider(
            color = colors.divider,
            thickness = 0.5.dp,
            modifier = Modifier.padding(vertical = BiliScriptSpacing.item)
        )
        ReadingWayRow(
            icon = Icons.Outlined.Share,
            title = "B 站分享半屏浮层",
            description = "在 B 站客户端分享视频给 BiliScript，不离开原应用即可半屏伴读。"
        )
    }
}

@Composable
private fun ReadingWayRow(
    icon: ImageVector,
    title: String,
    description: String
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = colors.accent,
            modifier = Modifier
                .padding(top = 2.dp)
                .size(20.dp)
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = description,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        }
    }
}
