package com.biliscript.android.ui.me

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun WatchLaterScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    val scope = rememberCoroutineScope()
    val accountState by store.accountState.collectAsState()

    var keyword by rememberSaveable { mutableStateOf("") }
    var debouncedKeyword by remember { mutableStateOf("") }
    var pageState by remember {
        mutableStateOf(PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null))
    }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var officialError by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableIntStateOf(0) }
    var requestSeq by remember { mutableIntStateOf(0) }

    LaunchedEffect(authManager) {
        authManager.initialize()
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
            pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null)
            loading = false
            loadingMore = false
            errorMessage = null
        } else {
            officialError = null
        }
    }

    suspend fun fetchPage(targetPage: Int, append: Boolean) {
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
                source = "watchlater",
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
                    ?: "稍后再看加载失败，请检查网络连接后重试。"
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

    LaunchedEffect(authenticatedMid, debouncedKeyword, reloadTick) {
        if (authenticatedMid == null) return@LaunchedEffect
        fetchPage(targetPage = 1, append = false)
    }

    WatchLaterContent(
        accountState = accountState,
        keyword = keyword,
        pageState = pageState,
        loading = loading,
        loadingMore = loadingMore,
        errorMessage = errorMessage,
        officialError = officialError,
        onBack = onBack,
        onKeywordChange = { keyword = it },
        onRefresh = {
            if (authenticatedMid != null && !loading && !loadingMore) {
                reloadTick++
            }
        },
        onLoadMore = {
            if (authenticatedMid != null && !loading && !loadingMore && pageState.hasMore) {
                scope.launch {
                    fetchPage(targetPage = pageState.page + 1, append = true)
                }
            }
        },
        onOpenVideo = onOpenVideo,
        onOpenAuthLogin = onOpenAuthLogin,
        onOpenOfficialWeb = {
            officialError = null
            launchOfficialLibrary("watchlater")
        },
        modifier = modifier
    )
}

@Composable
internal fun WatchLaterContent(
    accountState: AuthAccountState,
    keyword: String,
    pageState: PersonalLibraryPage,
    loading: Boolean,
    loadingMore: Boolean,
    errorMessage: String?,
    officialError: String?,
    onBack: () -> Unit,
    onKeywordChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    onOpenOfficialWeb: () -> Unit,
    modifier: Modifier = Modifier
) {
    val authenticated = accountState is AuthAccountState.Authenticated
    val listState = rememberLazyListState()
    val isScrolled by remember(authenticated, listState) {
        derivedStateOf {
            authenticated && (listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0)
        }
    }

    MeSubpageScaffold(
        title = "稍后再看",
        isScrolled = isScrolled,
        onBack = onBack,
        modifier = modifier.testTag("watch_later_screen"),
        backTestTag = "watch_later_back_button",
        onRefresh = if (authenticated) onRefresh else null,
        refreshing = loading,
        refreshContentDescription = "刷新稍后再看",
        refreshTestTag = "watch_later_refresh_button"
    ) { topOverlayPadding ->
        when (accountState) {
            AuthAccountState.Anonymous -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(
                            start = BiliScriptTheme.pageGutter,
                            top = topOverlayPadding + BiliScriptSpacing.group,
                            end = BiliScriptTheme.pageGutter,
                            bottom = BiliScriptSpacing.group
                        )
                ) {
                    MeLoginRequiredCard(
                        title = "登录后查看 B 站稍后再看",
                        officialButtonLabel = "在官方网页浏览稍后再看",
                        onOpenAuthLogin = onOpenAuthLogin,
                        onOpenOfficialWeb = onOpenOfficialWeb,
                        officialError = officialError,
                        loginButtonTestTag = "watch_later_login_button",
                        officialButtonTestTag = "watch_later_official_web_button"
                    )
                }
            }

            AuthAccountState.Refreshing -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .navigationBarsPadding()
                        .padding(
                            start = BiliScriptTheme.pageGutter,
                            top = topOverlayPadding + BiliScriptSpacing.group,
                            end = BiliScriptTheme.pageGutter,
                            bottom = BiliScriptSpacing.group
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
                    BiliLazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxSize()
                            .navigationBarsPadding()
                            .imePadding()
                            .testTag("watch_later_list"),
                        contentPadding = PaddingValues(
                            start = BiliScriptTheme.pageGutter,
                            top = topOverlayPadding + BiliScriptSpacing.group,
                            end = BiliScriptTheme.pageGutter,
                            bottom = BiliScriptSpacing.group
                        ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        item(key = "search") {
                            MeLibrarySearchField(
                                value = keyword,
                                onValueChange = onKeywordChange,
                                placeholder = "搜索稍后再看",
                                clearContentDescription = "清空稍后再看搜索",
                                inputTestTag = "watch_later_search_input",
                                clearTestTag = "watch_later_search_clear"
                            )
                        }

                        if (!errorMessage.isNullOrBlank()) {
                            item(key = "error") {
                                MeLibraryErrorBanner(
                                    message = errorMessage,
                                    onRetry = onRefresh,
                                    errorTestTag = "watch_later_error"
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
                                        message = if (keyword.isNotBlank()) "未找到匹配视频" else "稍后再看暂无视频",
                                        modifier = Modifier.testTag("watch_later_empty")
                                    )
                                }
                            }

                            else -> {
                                items(
                                    items = pageState.items,
                                    key = { it.bvid }
                                ) { item ->
                                    MeLibraryVideoCardRow(
                                        input = item.input,
                                        title = item.title,
                                        author = item.author,
                                        durationSec = item.durationSec,
                                        coverUrl = item.coverUrl,
                                        onClick = { onOpenVideo(item.input) },
                                        modifier = Modifier.testTag("watch_later_item_${item.bvid}")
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
                                    indicatorTestTag = "watch_later_page_indicator",
                                    loadMoreTestTag = "watch_later_load_more"
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
