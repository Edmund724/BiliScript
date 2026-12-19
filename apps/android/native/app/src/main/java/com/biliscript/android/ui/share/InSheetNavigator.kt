package com.biliscript.android.ui.share

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONObject

@Immutable
internal sealed interface InSheetRoute {
    val wireKey: String

    @Immutable
    data object ReaderRoot : InSheetRoute {
        override val wireKey: String = "root"
    }

    @Immutable
    data object Notes : InSheetRoute {
        override val wireKey: String = "notes"
    }

    @Immutable
    data object ConversationHistory : InSheetRoute {
        override val wireKey: String = "history"
    }

    @Immutable
    data class QuickSettings(val initialGroup: String = "appearance") : InSheetRoute {
        override val wireKey: String = "settings:$initialGroup"
    }

    companion object {
        fun fromWireKey(raw: String): InSheetRoute = when {
            raw == "notes" -> Notes
            raw == "history" -> ConversationHistory
            raw.startsWith("settings:") -> QuickSettings(raw.removePrefix("settings:").ifBlank { "appearance" })
            else -> ReaderRoot
        }
    }
}

@Stable
internal class InSheetNavigatorState(
    initialStack: List<InSheetRoute> = listOf(InSheetRoute.ReaderRoot)
) {
    private var stackState by mutableStateOf(
        initialStack.ifEmpty { listOf(InSheetRoute.ReaderRoot) }
    )
    private var previousDepth by mutableIntStateOf(stackState.size)

    val stack: List<InSheetRoute>
        get() = stackState

    val current: InSheetRoute
        get() = stackState.last()

    val canPop: Boolean
        get() = stackState.size > 1

    val isLastTransitionForward: Boolean
        get() = stackState.size >= previousDepth

    fun push(route: InSheetRoute) {
        if (stackState.lastOrNull() == route) return
        previousDepth = stackState.size
        stackState = stackState + route
    }

    fun pop(): Boolean {
        if (stackState.size <= 1) return false
        previousDepth = stackState.size
        stackState = stackState.dropLast(1)
        return true
    }

    fun resetToRoot() {
        previousDepth = stackState.size
        stackState = listOf(InSheetRoute.ReaderRoot)
    }

    companion object {
        val Saver: Saver<InSheetNavigatorState, Any> = listSaver<InSheetNavigatorState, String>(
            save = { state -> state.stack.map { it.wireKey } },
            restore = { keys ->
                val routes = keys.map(InSheetRoute::fromWireKey)
                InSheetNavigatorState(routes.ifEmpty { listOf(InSheetRoute.ReaderRoot) })
            }
        )
    }
}

@Composable
internal fun rememberInSheetNavigator(
    initialStack: List<InSheetRoute> = listOf(InSheetRoute.ReaderRoot)
): InSheetNavigatorState = rememberSaveable(saver = InSheetNavigatorState.Saver) {
    InSheetNavigatorState(initialStack)
}

@Composable
internal fun InSheetNavigatorHost(
    navigator: InSheetNavigatorState,
    onDismissRoot: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable (route: InSheetRoute) -> Unit
) {
    BackHandler(enabled = true) {
        if (!navigator.pop()) {
            onDismissRoot()
        }
    }

    AnimatedContent(
        targetState = navigator.current,
        modifier = modifier
            .fillMaxSize()
            .testTag("in_sheet_navigator"),
        transitionSpec = {
            val forward = navigator.isLastTransitionForward
            if (forward) {
                (slideInHorizontally(tween(220)) { it } + fadeIn(tween(180))) togetherWith
                    (slideOutHorizontally(tween(220)) { -it / 4 } + fadeOut(tween(150)))
            } else {
                (slideInHorizontally(tween(200)) { -it / 4 } + fadeIn(tween(180))) togetherWith
                    (slideOutHorizontally(tween(200)) { it } + fadeOut(tween(150)))
            }
        },
        label = "in_sheet_push_transition"
    ) { route ->
        content(route)
    }
}

@Composable
internal fun InSheetSubpageScaffold(
    title: String,
    onBack: () -> Unit,
    pageTag: String,
    modifier: Modifier = Modifier,
    isScrolled: Boolean = false,
    content: @Composable (topOverlayPadding: Dp) -> Unit
) {
    BiliSubpageScaffold(
        title = title,
        isScrolled = isScrolled,
        modifier = modifier.testTag(pageTag),
        onBack = onBack,
        backButtonTestTag = "in_sheet_back_button",
        backContentDescription = "返回阅读",
        applyStatusBarPadding = false,
        content = content
    )
}

@Composable
internal fun InSheetQuickSettingsContent(
    settings: MobileSettings,
    onUpdateSettings: suspend (JSONObject) -> Unit,
    onOpenFullSettingsInMain: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    topOverlayPadding: Dp = 0.dp,
    scrollState: ScrollState = rememberScrollState()
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()

    Column(
        modifier = modifier
            .fillMaxSize()
            .biliVerticalScroll(scrollState)
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = topOverlayPadding + BiliScriptSpacing.group,
                bottom = LocalBottomOverlayPadding.current + BiliScriptSpacing.group
            ),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
            BiliSectionHeader(title = "外观与排版")
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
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
                selected = settings.readerTheme,
                onSelect = { mode ->
                    scope.launch {
                        onUpdateSettings(JSONObject().put("readerTheme", mode.wireValue))
                    }
                }
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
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
                selected = settings.readerPalette,
                onSelect = { palette ->
                    scope.launch {
                        onUpdateSettings(JSONObject().put("readerPalette", palette.wireValue))
                    }
                }
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "阅读字号缩放",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
                Text(
                    text = "${settings.readerFontSizeScale}%",
                    style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                    color = colors.accent
                )
            }
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                BiliSecondaryButton(
                    text = "缩小",
                    onClick = {
                        val next = (settings.readerFontSizeScale - 10).coerceAtLeast(ReaderFontScale.range.first)
                        scope.launch {
                            onUpdateSettings(JSONObject().put("readerFontSizeScale", next))
                        }
                    },
                    enabled = settings.readerFontSizeScale > ReaderFontScale.range.first,
                    modifier = Modifier.weight(1f)
                )
                BiliSecondaryButton(
                    text = "重置",
                    onClick = {
                        scope.launch {
                            onUpdateSettings(JSONObject().put("readerFontSizeScale", ReaderFontScale.DEFAULT))
                        }
                    },
                    enabled = settings.readerFontSizeScale != ReaderFontScale.DEFAULT,
                    modifier = Modifier.weight(1f)
                )
                BiliSecondaryButton(
                    text = "放大",
                    onClick = {
                        val next = (settings.readerFontSizeScale + 10).coerceAtMost(ReaderFontScale.range.last)
                        scope.launch {
                            onUpdateSettings(JSONObject().put("readerFontSizeScale", next))
                        }
                    },
                    enabled = settings.readerFontSizeScale < ReaderFontScale.range.last,
                    modifier = Modifier.weight(1f)
                )
            }
        }

        if (onOpenFullSettingsInMain != null) {
            BiliSecondaryButton(
                text = "在主应用中打开完整设置",
                onClick = onOpenFullSettingsInMain,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("in_sheet_open_full_settings")
            )
        }
    }
}
