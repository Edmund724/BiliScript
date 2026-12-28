package com.biliscript.mobile.settings

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliFloatingNavCircleButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll
import kotlinx.coroutines.delay

private val MASTER_DETAIL_BREAKPOINT = 600.dp

internal enum class SettingsPaneLayout { SCROLL, CENTERED, FIXED }

private val settingsSelectionSaver = Saver<MutableState<SettingsSection?>, String>(
    save = { it.value?.wireKey.orEmpty() },
    restore = { mutableStateOf(SettingsSection.fromWireOrNull(it)) }
)

@Composable
internal fun rememberSettingsSelection(initialGroup: String? = null): MutableState<SettingsSection?> =
    rememberSaveable(initialGroup, saver = settingsSelectionSaver) {
        mutableStateOf(SettingsSection.fromWireOrNull(initialGroup))
    }

// 详情、目录和搜索共用宿主提供的入口。保存分组标识即可，平台配置留在宿主。
@Composable
internal fun SettingsDirectory(
    statuses: SettingsSectionStatuses,
    onBack: () -> Unit,
    searchEntries: List<ResolvedSettingsSearchEntry>,
    backHandler: @Composable (Boolean, () -> Unit) -> Unit,
    modifier: Modifier = Modifier,
    selection: MutableState<SettingsSection?> = rememberSettingsSelection(),
    providerEditor: ProviderEditorTarget? = null,
    sectionSubtitles: Map<SettingsSection, String> = emptyMap(),
    saveFeedback: SnackbarHostState? = null,
    transferStep: TransferStep? = null,
    onTransferInactive: () -> Unit = {},
    pages: MutableMap<SettingsSection, @Composable () -> Unit>.() -> Unit
) {
    val details = buildMap(pages)
    val available = details.keys
    // 宽屏默认展示首项。进入嵌套编辑后，即使切回窄屏也应返回该平台列表。
    val selected = (providerEditor?.section ?: selection.value)?.takeIf { it in available }
    LaunchedEffect(selection.value, selected) {
        selection.value = selected
    }
    LaunchedEffect(selected == SettingsSection.TRANSFER) {
        if (selected != SettingsSection.TRANSFER) onTransferInactive()
    }
    SettingsWorkspace(
        statuses = statuses,
        activeSection = selected,
        onSectionChange = { selection.value = it },
        onBack = onBack,
        modifier = modifier,
        availableSections = available,
        sectionSubtitles = sectionSubtitles,
        searchEntries = searchEntries,
        saveFeedback = saveFeedback,
        backHandler = backHandler,
        paneLayout = { section -> transferPaneLayout(section, transferStep) }
    ) { section ->
        if (section != SettingsSection.TRANSFER || section == selected) details[section]?.invoke()
    }
}

@Composable
internal fun SettingsWorkspace(
    statuses: SettingsSectionStatuses,
    activeSection: SettingsSection?,
    onSectionChange: (SettingsSection?) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    availableSections: Collection<SettingsSection> = SettingsSection.entries,
    sectionSubtitles: Map<SettingsSection, String> = emptyMap(),
    searchEntries: List<ResolvedSettingsSearchEntry>? = null,
    saveFeedback: SnackbarHostState? = null,
    backHandler: @Composable (Boolean, () -> Unit) -> Unit = { _, _ -> },
    paneLayout: (SettingsSection) -> SettingsPaneLayout = { SettingsPaneLayout.SCROLL },
    detail: @Composable (SettingsSection) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val selected = activeSection?.takeIf { it in availableSections }
    val canSearch = searchEntries != null
    var searching by rememberSaveable(canSearch) { mutableStateOf(false) }
    val searchOpen = canSearch && searching
    var searchQuery by rememberSaveable { mutableStateOf("") }
    val searchAnchorState = remember { SettingsSearchAnchorState() }
    val entries = remember(searchEntries, availableSections) {
        searchEntries.orEmpty().filter { entry ->
            SettingsSection.fromWireOrNull(entry.meta.section)?.let(availableSections::contains) == true
        }
    }
    val searchHits = remember(searchQuery, entries) {
        searchSettingsEntries(entries, searchQuery)
    }

    fun openSearch() {
        if (searchOpen) return
        searchQuery = ""
        searchAnchorState.clear()
        searching = true
    }

    fun closeSearch() {
        if (!searchOpen) return
        searchQuery = ""
        searching = false
        searchAnchorState.clear()
    }

    fun openSearchResult(hit: SettingsSearchHit) {
        val section = SettingsSection.fromWireOrNull(hit.entry.meta.section) ?: return
        onSectionChange(section)
        searchQuery = ""
        searching = false
        searchAnchorState.navigateTo(hit.entry.item.id)
    }

    LaunchedEffect(searchAnchorState.landedToken) {
        val token = searchAnchorState.landedToken
        if (token < 0L || token != searchAnchorState.requestToken) return@LaunchedEffect
        delay(1500)
        if (searchAnchorState.requestToken == token) searchAnchorState.clear()
    }
    LaunchedEffect(searchAnchorState.requestToken) {
        val token = searchAnchorState.requestToken
        if (searchAnchorState.targetKey == null) return@LaunchedEffect
        delay(3000)
        if (searchAnchorState.requestToken == token) searchAnchorState.clear()
    }

    val detailScrollStates = SettingsSection.entries.associateWith { rememberScrollState() }
    val detailPane: @Composable (SettingsSection, Modifier, Dp) -> Unit = { section, paneModifier, topOverlayPadding ->
        val scrollState = detailScrollStates.getValue(section)
        val layout = paneLayout(section)
        Column(
            modifier = paneModifier
                .fillMaxHeight()
                .then(if (layout == SettingsPaneLayout.FIXED) Modifier else Modifier.biliVerticalScroll(scrollState))
                .navigationBarsPadding()
                .padding(
                    start = BiliScriptTheme.pageGutter,
                    end = BiliScriptTheme.pageGutter,
                    top = topOverlayPadding + BiliScriptSpacing.group,
                    bottom = BiliScriptSpacing.group
                )
                .testTag("settings_detail_pane"),
            verticalArrangement = if (layout == SettingsPaneLayout.CENTERED) Arrangement.Center else Arrangement.Top
        ) {
            detail(section)
        }
    }

    CompositionLocalProvider(LocalSettingsSearchAnchorState provides searchAnchorState) {
        Surface(
            modifier = modifier
                .fillMaxSize()
                .testTag("settings_screen"),
            color = colors.canvas
        ) {
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                val isWide = maxWidth >= MASTER_DETAIL_BREAKPOINT
                val effectiveWideSection = selected ?: SettingsSection.entries.firstOrNull { it in availableSections }
                val rootScrollState = rememberScrollState()
                val activeScrollState = selected?.let { detailScrollStates.getValue(it) } ?: rootScrollState
                val activePaneScrolled by remember(activeScrollState) {
                    derivedStateOf { activeScrollState.value > 0 }
                }

                val backToOverview = !isWide && selected != null && !searchOpen
                backHandler(searchOpen || backToOverview) {
                    when {
                        searchOpen -> closeSearch()
                        else -> onSectionChange(null)
                    }
                }

                if (isWide && effectiveWideSection != null) {
                    Column(modifier = Modifier.fillMaxSize()) {
                        SettingsTopBar(
                            title = "设置",
                            onBack = onBack,
                            backTestTag = "settings_back_button",
                            trailing = if (!canSearch) null else {
                                {
                                    if (searchOpen) {
                                        SettingsSearchCloseButton(onClick = ::closeSearch)
                                    } else {
                                        SettingsSearchButton(onClick = ::openSearch)
                                    }
                                }
                            }
                        )
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                        ) {
                            SettingsMasterRail(
                                selected = effectiveWideSection,
                                availableSections = availableSections,
                                onSelect = { section ->
                                    if (searchOpen) {
                                        searchQuery = ""
                                        searching = false
                                        searchAnchorState.clear()
                                    }
                                    onSectionChange(section)
                                },
                                modifier = Modifier
                                    .width(240.dp)
                                    .fillMaxHeight()
                                    .testTag("settings_master_pane")
                            )
                            VerticalDivider(color = colors.border, thickness = 1.dp)
                            if (searchOpen) {
                                SettingsSearchView(
                                    query = searchQuery,
                                    onQueryChange = { searchQuery = it },
                                    hits = searchHits,
                                    topPadding = BiliScriptSpacing.group,
                                    onSelect = ::openSearchResult,
                                    onClose = ::closeSearch,
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxHeight()
                                )
                            } else {
                                detailPane(effectiveWideSection, Modifier.weight(1f), 0.dp)
                            }
                        }
                    }
                } else {
                    BiliSubpageScaffold(
                        title = if (searchOpen) "搜索设置" else selected?.title ?: "设置",
                        isScrolled = if (searchOpen) false else activePaneScrolled,
                        onBack = {
                            when {
                                searchOpen -> closeSearch()
                                backToOverview -> onSectionChange(null)
                                else -> onBack()
                            }
                        },
                        backButtonTestTag = "settings_back_button",
                        trailing = if (searchOpen || !canSearch) null else {
                            {
                                BiliFloatingNavCircleButton(
                                    onClick = ::openSearch,
                                    contentDescription = SettingsSearchLabel,
                                    modifier = Modifier.testTag("settings_search_button"),
                                    icon = ReaderIcons.search
                                )
                            }
                        }
                    ) { topOverlayPadding ->
                        if (searchOpen) {
                            SettingsSearchView(
                                query = searchQuery,
                                onQueryChange = { searchQuery = it },
                                hits = searchHits,
                                topPadding = topOverlayPadding + BiliScriptSpacing.group,
                                onSelect = ::openSearchResult,
                                onClose = ::closeSearch,
                                modifier = Modifier.fillMaxSize()
                            )
                        } else {
                            AnimatedContent(
                                targetState = selected,
                                transitionSpec = {
                                    val enterDuration = 200
                                    val exitDuration = 180
                                    if (targetState != null && initialState == null) {
                                        (slideInHorizontally(animationSpec = tween(enterDuration)) { fullWidth -> fullWidth / 6 } +
                                            fadeIn(animationSpec = tween(enterDuration))) togetherWith
                                            (slideOutHorizontally(animationSpec = tween(exitDuration)) { fullWidth -> -fullWidth / 12 } +
                                                fadeOut(animationSpec = tween(150)))
                                    } else if (targetState == null && initialState != null) {
                                        (slideInHorizontally(animationSpec = tween(enterDuration)) { fullWidth -> -fullWidth / 6 } +
                                            fadeIn(animationSpec = tween(enterDuration))) togetherWith
                                            (slideOutHorizontally(animationSpec = tween(exitDuration)) { fullWidth -> fullWidth / 12 } +
                                                fadeOut(animationSpec = tween(150)))
                                    } else {
                                        fadeIn(animationSpec = tween(180)) togetherWith fadeOut(animationSpec = tween(150))
                                    }
                                },
                                modifier = Modifier.fillMaxSize(),
                                label = "settings_compact_navigation"
                            ) { targetSection ->
                                if (targetSection == null) {
                                    SettingsRootView(
                                        statuses = statuses,
                                        scrollState = rootScrollState,
                                        topOverlayPadding = topOverlayPadding,
                                        availableSections = availableSections,
                                        sectionSubtitles = sectionSubtitles,
                                        onOpenSection = { section -> onSectionChange(section) }
                                    )
                                } else {
                                    detailPane(targetSection, Modifier.fillMaxSize(), topOverlayPadding)
                                }
                            }
                        }
                    }
                }
                saveFeedback?.let { SnackbarHost(it, Modifier.align(Alignment.BottomCenter).navigationBarsPadding()) }
            }
        }
    }
}
