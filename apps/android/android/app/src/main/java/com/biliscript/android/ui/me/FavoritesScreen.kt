package com.biliscript.android.ui.me

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.VideoCoverThumbnail
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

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
    val accountState by store.accountState.collectAsState()
    var officialError by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(authManager) {
        authManager.initialize()
        if (authManager.hasStoredSession()) authManager.probeLiveAccount()
    }
    val launchOfficialLibrary = rememberOfficialLibraryLauncher(
        store = store,
        onOpenVideo = onOpenVideo,
        onError = { officialError = it }
    )
    key((accountState as? AuthAccountState.Authenticated)?.mid) {
        FavoritesContent(
            accountState = accountState,
            loadFolders = store::queryPersonalFolders,
            loadPreview = store::queryFolderPreview,
            loadVideos = { folder, page, keyword ->
                store.queryPersonalLibraryPage(
                    source = "folder",
                    folderIdentifier = folderQueryIdentifier(folder),
                    page = page,
                    keyword = keyword
                )
            },
            officialError = officialError,
            onBack = onBack,
            onOpenVideo = onOpenVideo,
            onOpenAuthLogin = onOpenAuthLogin,
            onOpenOfficialWeb = {
                officialError = null
                launchOfficialLibrary("space")
            },
            modifier = modifier
        )
    }
}

private val PersonalFolderItem.key: String get() = "$kind:$id"

@Composable
internal fun FavoritesContent(
    accountState: AuthAccountState,
    loadFolders: suspend () -> Result<List<PersonalFolderItem>>,
    loadPreview: suspend (PersonalFolderItem) -> Result<List<PersonalLibraryItem>>,
    loadVideos: suspend (PersonalFolderItem, Int, String) -> Result<PersonalLibraryPage>,
    officialError: String?,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenOfficialWeb: () -> Unit,
    modifier: Modifier = Modifier
) {
    val mid = (accountState as? AuthAccountState.Authenticated)?.mid
    var selectedTab by rememberSaveable(mid) { mutableStateOf(FavoritesTab.FOLDERS) }
    var directoryQuery by rememberSaveable(mid, selectedTab) { mutableStateOf("") }
    var selectedKey by rememberSaveable(mid) { mutableStateOf<String?>(null) }
    var videoQuery by rememberSaveable(mid, selectedKey) { mutableStateOf("") }
    var folders by remember(mid) { mutableStateOf<List<PersonalFolderItem>>(emptyList()) }
    var directoryRevision by remember(mid) { mutableIntStateOf(0) }
    var foldersLoading by remember(mid) { mutableStateOf(mid != null) }
    var foldersError by remember(mid) { mutableStateOf<String?>(null) }
    val previews = remember(mid, directoryRevision) {
        mutableStateMapOf<String, List<PersonalLibraryItem>>()
    }
    val previewPermit = remember { Semaphore(1) }

    LaunchedEffect(mid, directoryRevision) {
        if (mid == null) return@LaunchedEffect
        foldersLoading = true
        foldersError = null
        loadFolders().onSuccess { loaded ->
            folders = loaded.distinctBy { it.key }
            if (folders.none { it.key == selectedKey }) selectedKey = null
        }.onFailure {
            foldersError = it.message ?: "收藏目录加载失败，请检查网络连接后重试。"
        }
        foldersLoading = false
    }

    val activeFolder = folders.firstOrNull { it.key == selectedKey }
    val directory = activeFolder == null
    val visibleFolders = remember(folders, selectedTab, directoryQuery) {
        folders.filter {
            val matchesTab = when (selectedTab) {
                FavoritesTab.FOLDERS -> it.kind == "created_folder" || it.kind == "collected_folder"
                FavoritesTab.SEASONS -> it.kind == "collected_season"
            }
            matchesTab && it.title.contains(directoryQuery.trim(), ignoreCase = true)
        }
    }
    var videoRevision by remember { mutableIntStateOf(0) }
    var targetPage by remember(selectedKey, videoQuery, videoRevision) { mutableIntStateOf(1) }
    var pageState by remember(mid, selectedKey, videoQuery) {
        mutableStateOf(PersonalLibraryPage(emptyList(), hasMore = false, page = 1))
    }
    var videoError by remember(selectedKey, videoQuery) { mutableStateOf<String?>(null) }
    var videoLoading by remember(selectedKey, videoQuery) { mutableStateOf(!directory) }
    LaunchedEffect(mid, activeFolder, videoQuery, targetPage, videoRevision) {
        val folder = activeFolder ?: return@LaunchedEffect
        videoLoading = true
        videoError = null
        val page = targetPage
        val keyword = videoQuery.trim()
        if (page == 1 && keyword.isNotEmpty()) delay(250L)
        loadVideos(folder, page, keyword).onSuccess { fetched ->
            val previous = if (page == 1) emptyList() else pageState.items
            val merged = (previous + fetched.items).distinctBy { it.bvid }
            pageState = fetched.copy(items = merged, hasMore = fetched.hasMore && merged.size > previous.size)
            if (page == 1 && keyword.isEmpty()) previews[folder.key] = merged.take(3)
        }.onFailure {
            videoError = it.message ?: "收藏列表加载失败，请检查网络连接后重试。"
        }
        videoLoading = false
    }

    val keyword = if (directory) directoryQuery else videoQuery
    val loadingMore = !directory && videoLoading && targetPage > 1
    val loading = if (directory) foldersLoading else videoLoading && !loadingMore
    val errorMessage = if (directory) foldersError else videoError
    val hasContent = if (directory) visibleFolders.isNotEmpty() else pageState.items.isNotEmpty()
    val onRefresh: () -> Unit = {
        if (directory) {
            if (!foldersLoading) directoryRevision++
        } else if (!videoLoading) videoRevision++
    }
    val goBack: () -> Unit = { if (directory) onBack() else selectedKey = null }
    BackHandler(enabled = !directory, onBack = goBack)
    val directoryState = key(mid, selectedTab) { rememberLazyListState() }
    val listState = when {
        !hasContent -> rememberLazyListState()
        activeFolder == null -> directoryState
        else -> key(activeFolder.key) { rememberLazyListState() }
    }
    val isScrolled by remember(listState) { derivedStateOf { listState.canScrollBackward } }

    MeSubpageScaffold(
        title = activeFolder?.title ?: "我的收藏",
        isScrolled = isScrolled,
        onBack = goBack,
        modifier = modifier.testTag("favorites_screen"),
        backTestTag = "favorites_back_button",
        onRefresh = if (mid != null) onRefresh else null,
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
                    isRefreshing = loading && hasContent,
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
                        if (directory) {
                            item(key = "segment") {
                                BiliSegmentedControl(
                                    options = FavoritesTab.entries.map { BiliSegmentOption(it, it.label) },
                                    selected = selectedTab,
                                    onSelect = { selectedTab = it },
                                    modifier = Modifier.testTag("favorites_tabs")
                                )
                            }
                        }
                        item(key = "search") {
                            MeLibrarySearchField(
                                value = keyword,
                                onValueChange = { if (directory) directoryQuery = it else videoQuery = it },
                                placeholder = if (directory) "搜索${selectedTab.label}名称" else "搜索当前${selectedTab.label}内的视频",
                                clearContentDescription = "清空收藏搜索",
                                inputTestTag = "favorites_search_input",
                                clearTestTag = "favorites_search_clear",
                                modifier = Modifier.padding(bottom = BiliScriptSpacing.xs)
                            )
                        }

                        if (!errorMessage.isNullOrBlank()) {
                            item(key = "error") {
                                MeLibraryErrorBanner(message = errorMessage, onRetry = onRefresh, errorTestTag = "favorites_error")
                            }
                        }
                        when {
                            loading && !hasContent -> item(key = "loading") { MeLibraryLoadingIndicator() }
                            !hasContent && errorMessage.isNullOrBlank() -> item(key = "empty") {
                                val target = if (directory) selectedTab.label else "视频"
                                MeLibraryEmptyCard(
                                    message = if (keyword.isNotBlank()) "未找到匹配的$target" else "暂无$target",
                                    modifier = Modifier.testTag("favorites_empty")
                                )
                            }
                            directory -> items(visibleFolders, key = { it.key }) { folder ->
                                LaunchedEffect(mid, folder.key, directoryRevision, foldersLoading) {
                                    if (foldersLoading) return@LaunchedEffect
                                    if (folder.count == 0 || folder.key in previews) return@LaunchedEffect
                                    snapshotFlow { listState.layoutInfo.visibleItemsInfo.any { it.key == folder.key } }
                                        .first { it }
                                    previewPermit.withPermit {
                                        if (folder.key in previews) return@withPermit
                                        // 取消已开始的 QuickJS 求值会销毁共享引擎。
                                        withContext(NonCancellable) {
                                            previews[folder.key] = loadPreview(folder).getOrDefault(emptyList())
                                        }
                                    }
                                }
                                FolderPreviewCard(
                                    folder = folder,
                                    videos = previews[folder.key],
                                    onSelect = { selectedKey = folder.key },
                                    onOpenVideo = onOpenVideo
                                )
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
                                        coverUrl = item.coverUrl,
                                        onClick = { onOpenVideo(item.input) },
                                        modifier = Modifier.testTag("favorites_item_${item.bvid}")
                                    )
                                }
                            }
                        }

                        if (!directory && pageState.items.isNotEmpty() && (pageState.hasMore || pageState.page > 1)) {
                            item(key = "load_more") {
                                val countLabel = if ((pageState.totalCount ?: 0) > 0) {
                                    "已加载 ${pageState.items.size} / ${pageState.totalCount} · 第 ${pageState.page} 页"
                                } else {
                                    "已加载 ${pageState.items.size} · 第 ${pageState.page} 页"
                                }
                                MeLibraryLoadMoreFooter(
                                    statusLabel = countLabel,
                                    hasMore = pageState.hasMore,
                                    loadingMore = loadingMore,
                                    onLoadMore = { if (!videoLoading) targetPage = pageState.page + 1 },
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

@Composable
private fun FolderPreviewCard(
    folder: PersonalFolderItem,
    videos: List<PersonalLibraryItem>?,
    onSelect: () -> Unit,
    onOpenVideo: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        modifier = Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth()
                .heightIn(min = BiliScriptTouchMin)
                .testTag("favorites_folder_${folder.id}")
                .clickable(role = Role.Button, onClick = onSelect),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
        ) {
            Text(
                text = folder.title,
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = "${folder.count} 个内容",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.textSecondary
            )
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = colors.textFaint)
        }
        if (folder.count == 0 || videos?.isEmpty() == true) return@BiliSurfaceCard
        Row(
            modifier = Modifier.fillMaxWidth().padding(bottom = BiliScriptSpacing.xs),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            repeat(3) { index ->
                val video = videos?.getOrNull(index)
                if (video == null && (videos != null || index >= folder.count)) {
                    Spacer(Modifier.weight(1f))
                } else {
                    Column(
                        modifier = Modifier.weight(1f)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .then(
                                if (video == null) Modifier else Modifier
                                    .testTag("favorites_preview_${folder.id}_${video.bvid}")
                                    .clickable(role = Role.Button) { onOpenVideo(video.input) }
                            ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                    ) {
                        VideoCoverThumbnail(
                            coverUrl = video?.coverUrl,
                            cornerRadius = BiliScriptRadius.sm,
                            modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f)
                        )
                        Text(
                            text = video?.title.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textPrimary,
                            minLines = 2,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
