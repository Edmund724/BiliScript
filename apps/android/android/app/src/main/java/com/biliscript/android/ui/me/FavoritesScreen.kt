package com.biliscript.android.ui.me

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class FavoritesTab(val label: String) {
    FOLDERS("收藏夹"),
    SEASONS("订阅合集")
}

@Composable
internal fun FavoritesScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    val scope = rememberCoroutineScope()
    val accountState by store.accountState.collectAsState()

    var selectedTab by rememberSaveable { mutableStateOf(FavoritesTab.FOLDERS) }
    var keyword by rememberSaveable { mutableStateOf("") }
    var debouncedKeyword by remember { mutableStateOf("") }
    var folders by remember { mutableStateOf<List<PersonalFolderItem>>(emptyList()) }
    var foldersLoadedForMid by remember { mutableStateOf<Long?>(null) }
    var selectedFavoriteId by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedSeasonId by rememberSaveable { mutableStateOf<String?>(null) }
    var pageState by remember {
        mutableStateOf(PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null))
    }
    var foldersLoading by remember { mutableStateOf(false) }
    var foldersError by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var officialError by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableIntStateOf(0) }
    var requestSeq by remember { mutableIntStateOf(0) }

    LaunchedEffect(authManager) {
        authManager.initialize()
        if (authManager.hasStoredSession()) {
            authManager.probeLiveAccount()
        }
    }

    val launchOfficialLibrary = rememberOfficialLibraryLauncher(
        store = store,
        onOpenVideo = onOpenVideo,
        onError = { officialError = it }
    )

    LaunchedEffect(keyword) {
        if (keyword.isBlank()) {
            debouncedKeyword = ""
        } else {
            delay(250L)
            debouncedKeyword = keyword.trim()
        }
    }

    val authenticatedMid = (accountState as? AuthAccountState.Authenticated)?.mid

    LaunchedEffect(authenticatedMid) {
        if (authenticatedMid == null) {
            requestSeq++
            folders = emptyList()
            foldersLoadedForMid = null
            foldersLoading = false
            foldersError = null
            pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null)
            loading = false
            loadingMore = false
            errorMessage = null
        } else {
            officialError = null
        }
    }

    LaunchedEffect(authenticatedMid, reloadTick) {
        val mid = authenticatedMid ?: return@LaunchedEffect
        if (foldersLoadedForMid == mid) return@LaunchedEffect
        foldersLoading = true
        foldersError = null
        try {
            store.queryPersonalFolders()
                .onSuccess { loaded ->
                    folders = loaded
                    foldersLoadedForMid = mid
                }
                .onFailure { error ->
                    foldersError = error.message?.takeIf { it.isNotBlank() }
                        ?: "收藏夹列表加载失败，请检查网络连接后重试。"
                }
        } finally {
            foldersLoading = false
        }
    }

    val favoriteFolders = remember(folders) {
        folders.filter { it.kind == "created_folder" || it.kind == "collected_folder" }
    }
    val seasonFolders = remember(folders) {
        folders.filter { it.kind == "collected_season" }
    }
    val visibleFolders = when (selectedTab) {
        FavoritesTab.FOLDERS -> favoriteFolders
        FavoritesTab.SEASONS -> seasonFolders
    }
    val activeFolder = when (selectedTab) {
        FavoritesTab.FOLDERS -> favoriteFolders.firstOrNull { it.id == selectedFavoriteId }
            ?: favoriteFolders.firstOrNull()
        FavoritesTab.SEASONS -> seasonFolders.firstOrNull { it.id == selectedSeasonId }
            ?: seasonFolders.firstOrNull()
    }

    suspend fun fetchPage(folder: PersonalFolderItem, targetPage: Int, append: Boolean) {
        if (authenticatedMid == null) return
        val seq = if (append) requestSeq else ++requestSeq
        if (append) {
            loadingMore = true
        } else {
            loading = true
        }
        errorMessage = null

        try {
            val result = store.queryPersonalLibraryPage(
                source = "folder",
                folderIdentifier = folderQueryIdentifier(folder),
                page = targetPage,
                pageSize = 20,
                keyword = debouncedKeyword
            )

            if (seq != requestSeq) return

            result.onSuccess { fetched ->
                val uniqueFetched = fetched.items.distinctBy { it.bvid }
                pageState = if (append) {
                    val existingKeys = pageState.items.mapTo(HashSet()) { it.bvid }
                    val merged = pageState.items + uniqueFetched.filterNot { it.bvid in existingKeys }
                    fetched.copy(
                        items = merged,
                        hasMore = fetched.hasMore && uniqueFetched.isNotEmpty()
                    )
                } else {
                    fetched.copy(items = uniqueFetched)
                }
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "收藏列表加载失败，请检查网络连接后重试。"
            }
        } finally {
            if (seq == requestSeq) {
                if (append) {
                    loadingMore = false
                } else {
                    loading = false
                }
            }
        }
    }

    LaunchedEffect(authenticatedMid, foldersLoadedForMid, selectedTab, activeFolder?.id, debouncedKeyword, reloadTick) {
        val mid = authenticatedMid ?: return@LaunchedEffect
        if (foldersLoadedForMid != mid) return@LaunchedEffect
        val folder = activeFolder
        if (folder == null) {
            requestSeq++
            pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = 0)
            errorMessage = null
            loading = false
            loadingMore = false
            return@LaunchedEffect
        }
        fetchPage(folder = folder, targetPage = 1, append = false)
    }

    val effectiveLoading = foldersLoading || loading
    val effectiveError = foldersError ?: errorMessage

    FavoritesContent(
        accountState = accountState,
        selectedTab = selectedTab,
        folders = visibleFolders,
        selectedFolderId = activeFolder?.id,
        keyword = keyword,
        pageState = pageState,
        loading = effectiveLoading,
        loadingMore = loadingMore,
        errorMessage = effectiveError,
        officialError = officialError,
        onBack = onBack,
        onSelectTab = { selectedTab = it },
        onSelectFolder = { folder ->
            when (selectedTab) {
                FavoritesTab.FOLDERS -> selectedFavoriteId = folder.id
                FavoritesTab.SEASONS -> selectedSeasonId = folder.id
            }
        },
        onKeywordChange = { keyword = it },
        onRefresh = {
            if (authenticatedMid != null && !effectiveLoading) {
                foldersLoadedForMid = null
                reloadTick++
            }
        },
        onLoadMore = {
            val folder = activeFolder
            if (authenticatedMid != null && folder != null && !effectiveLoading && !loadingMore && pageState.hasMore) {
                scope.launch {
                    fetchPage(folder = folder, targetPage = pageState.page + 1, append = true)
                }
            }
        },
        onOpenVideo = onOpenVideo,
        onOpenAuthLogin = onOpenAuthLogin,
        onOpenOfficialWeb = {
            officialError = null
            launchOfficialLibrary("space")
        },
        modifier = modifier
    )
}

@Composable
internal fun FavoritesContent(
    accountState: AuthAccountState,
    selectedTab: FavoritesTab,
    folders: List<PersonalFolderItem>,
    selectedFolderId: String?,
    keyword: String,
    pageState: PersonalLibraryPage,
    loading: Boolean,
    loadingMore: Boolean,
    errorMessage: String?,
    officialError: String?,
    onBack: () -> Unit,
    onSelectTab: (FavoritesTab) -> Unit,
    onSelectFolder: (PersonalFolderItem) -> Unit,
    onKeywordChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenOfficialWeb: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val authenticated = accountState is AuthAccountState.Authenticated
    val listState = rememberLazyListState()
    val isScrolled by remember(authenticated, listState) {
        derivedStateOf {
            authenticated && (listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0)
        }
    }

    MeSubpageScaffold(
        title = "我的收藏",
        isScrolled = isScrolled,
        onBack = onBack,
        modifier = modifier.testTag("favorites_screen"),
        backTestTag = "favorites_back_button",
        onRefresh = if (authenticated) onRefresh else null,
        refreshing = loading,
        refreshContentDescription = "刷新我的收藏",
        refreshTestTag = "favorites_refresh_button"
    ) { topOverlayPadding ->
        when (accountState) {
            AuthAccountState.Anonymous -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(
                            start = BiliScriptSpacing.lg,
                            top = topOverlayPadding + BiliScriptSpacing.lg,
                            end = BiliScriptSpacing.lg,
                            bottom = BiliScriptSpacing.lg
                        )
                ) {
                    MeLoginRequiredCard(
                        title = "登录后浏览收藏夹与订阅合集",
                        officialButtonLabel = "在官方网页浏览收藏",
                        onOpenAuthLogin = onOpenAuthLogin,
                        onOpenOfficialWeb = onOpenOfficialWeb,
                        officialError = officialError,
                        loginButtonTestTag = "favorites_login_button",
                        officialButtonTestTag = "favorites_official_web_button"
                    )
                }
            }

            AuthAccountState.Refreshing -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(
                            start = BiliScriptSpacing.lg,
                            top = topOverlayPadding + BiliScriptSpacing.lg,
                            end = BiliScriptSpacing.lg,
                            bottom = BiliScriptSpacing.lg
                        )
                ) {
                    MeAccountRefreshingCard()
                }
            }

            is AuthAccountState.Authenticated -> {
                MeLibraryPullToRefreshBox(
                    isRefreshing = loading && pageState.items.isNotEmpty(),
                    onRefresh = onRefresh,
                    topOverlayPadding = topOverlayPadding,
                    modifier = Modifier.fillMaxSize()
                ) {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxSize()
                            .navigationBarsPadding()
                            .imePadding()
                            .testTag("favorites_list"),
                        contentPadding = PaddingValues(
                            start = BiliScriptSpacing.lg,
                            top = topOverlayPadding + BiliScriptSpacing.lg,
                            end = BiliScriptSpacing.lg,
                            bottom = BiliScriptSpacing.lg
                        ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        item(key = "segment") {
                            BiliSegmentedControl(
                                options = FavoritesTab.entries.map { BiliSegmentOption(it, it.label) },
                                selected = selectedTab,
                                onSelect = onSelectTab,
                                modifier = Modifier.testTag("favorites_tabs")
                            )
                        }

                        if (folders.isNotEmpty()) {
                            item(key = "folders") {
                                LazyRow(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("favorites_folder_chips"),
                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                                ) {
                                    items(items = folders, key = { "${it.kind}:${it.id}" }) { folder ->
                                        val selected = folder.id == selectedFolderId
                                        val chipShape = RoundedCornerShape(BiliScriptRadius.pill)
                                        Row(
                                            modifier = Modifier
                                                .heightIn(min = BiliScriptTouchMin)
                                                .clip(chipShape)
                                                .background(if (selected) colors.accentSoft else colors.surface2)
                                                .clickable(role = Role.Tab) { onSelectFolder(folder) }
                                                .padding(horizontal = BiliScriptSpacing.md)
                                                .testTag("favorites_folder_${folder.id}"),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                                        ) {
                                            Text(
                                                text = folder.title,
                                                style = MaterialTheme.typography.labelLarge.copy(
                                                    fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal
                                                ),
                                                color = if (selected) colors.accent else colors.textSecondary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                            if (folder.count > 0) {
                                                Text(
                                                    text = "${folder.count}",
                                                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                                    color = if (selected) colors.accent else colors.textFaint
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        item(key = "search") {
                            MeLibrarySearchField(
                                value = keyword,
                                onValueChange = onKeywordChange,
                                placeholder = "搜索${selectedTab.label}",
                                clearContentDescription = "清空收藏搜索",
                                inputTestTag = "favorites_search_input",
                                clearTestTag = "favorites_search_clear",
                                modifier = Modifier.padding(bottom = BiliScriptSpacing.xs)
                            )
                        }

                        if (!errorMessage.isNullOrBlank()) {
                            item(key = "error") {
                                MeLibraryErrorBanner(
                                    message = errorMessage,
                                    onRetry = onRefresh,
                                    errorTestTag = "favorites_error"
                                )
                            }
                        }

                        when {
                            loading && pageState.items.isEmpty() -> {
                                item(key = "loading") {
                                    MeLibraryLoadingIndicator()
                                }
                            }

                            pageState.items.isEmpty() && errorMessage.isNullOrBlank() -> {
                                item(key = "empty") {
                                    MeLibraryEmptyCard(
                                        message = if (keyword.isNotBlank()) "未找到匹配视频" else "当前${selectedTab.label}暂无视频",
                                        modifier = Modifier.testTag("favorites_empty")
                                    )
                                }
                            }

                            else -> {
                                items(
                                    items = pageState.items,
                                    key = { it.bvid }
                                ) { item ->
                                    MeLibraryVideoCardRow(
                                        title = item.title,
                                        author = item.author,
                                        durationSec = item.durationSec,
                                        onClick = { onOpenVideo(item.input) },
                                        modifier = Modifier.testTag("favorites_item_${item.bvid}")
                                    )
                                }
                            }
                        }

                        if (pageState.items.isNotEmpty() && (pageState.hasMore || pageState.page > 1)) {
                            item(key = "load_more") {
                                val countLabel = if (pageState.totalCount != null && pageState.totalCount > 0) {
                                    "已加载 ${pageState.items.size} / ${pageState.totalCount} · 第 ${pageState.page} 页"
                                } else {
                                    "已加载 ${pageState.items.size} · 第 ${pageState.page} 页"
                                }
                                MeLibraryLoadMoreFooter(
                                    statusLabel = countLabel,
                                    hasMore = pageState.hasMore,
                                    loadingMore = loadingMore,
                                    onLoadMore = onLoadMore,
                                    indicatorTestTag = "favorites_page_indicator",
                                    loadMoreTestTag = "favorites_load_more"
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
