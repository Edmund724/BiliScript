package com.biliscript.android.ui.me

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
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
import com.biliscript.android.model.WatchHistoryCursor
import com.biliscript.android.model.WatchHistoryItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.theme.BiliScriptSpacing
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

internal fun filterWatchHistoryItems(
    items: List<WatchHistoryItem>,
    keyword: String
): List<WatchHistoryItem> {
    val query = keyword.trim()
    if (query.isEmpty()) return items
    return items.filter { item ->
        item.title.contains(query, ignoreCase = true) ||
            item.author.contains(query, ignoreCase = true) ||
            (item.partTitle?.contains(query, ignoreCase = true) == true)
    }
}

internal fun formatWatchHistoryMeta(item: WatchHistoryItem): String? {
    val parts = buildList {
        val part = item.partTitle?.trim()?.takeIf { it.isNotEmpty() && it != item.title }
        if (part != null) add(part)
        val progress = item.progressSec
        if (progress != null) {
            when {
                progress < 0 -> add("已看完")
                progress > 0 -> add("看到 ${formatTimestampSeconds(progress.toDouble())}")
            }
        }
        if (item.viewAtSec > 0L) {
            val formatted = formatViewedAt(item.viewAtSec)
            if (formatted.isNotEmpty()) add(formatted)
        }
    }
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}

private fun formatViewedAt(viewAtSec: Long): String {
    if (viewAtSec <= 0L) return ""
    return runCatching {
        val target = Date(viewAtSec * 1000L)
        val nowCal = Calendar.getInstance()
        val targetCal = Calendar.getInstance().apply { time = target }
        val pattern = if (nowCal.get(Calendar.YEAR) == targetCal.get(Calendar.YEAR)) {
            "MM-dd HH:mm"
        } else {
            "yyyy-MM-dd HH:mm"
        }
        SimpleDateFormat(pattern, Locale.getDefault()).format(target)
    }.getOrDefault("")
}

@Composable
internal fun WatchHistoryScreen(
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
    var items by remember { mutableStateOf<List<WatchHistoryItem>>(emptyList()) }
    var cursor by remember { mutableStateOf<WatchHistoryCursor?>(null) }
    var hasMore by remember { mutableStateOf(false) }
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

    val authenticatedMid = (accountState as? AuthAccountState.Authenticated)?.mid

    LaunchedEffect(authenticatedMid) {
        if (authenticatedMid == null) {
            requestSeq++
            items = emptyList()
            cursor = null
            hasMore = false
            loading = false
            loadingMore = false
            errorMessage = null
        } else {
            officialError = null
        }
    }

    suspend fun fetchPage(nextCursor: WatchHistoryCursor?, append: Boolean) {
        if (authenticatedMid == null) return
        val seq = if (append) requestSeq else ++requestSeq
        if (append) {
            loadingMore = true
        } else {
            loading = true
        }
        errorMessage = null

        try {
            val result = store.queryWatchHistoryPage(
                cursor = nextCursor,
                pageSize = 20
            )
            if (seq != requestSeq) return

            result.onSuccess { fetched ->
                val uniqueFetched = fetched.items.distinctBy { it.id }
                if (append) {
                    val existingIds = items.mapTo(HashSet()) { it.id }
                    val merged = items + uniqueFetched.filterNot { it.id in existingIds }
                    items = merged
                    cursor = fetched.cursor
                    hasMore = fetched.hasMore && fetched.cursor != null && uniqueFetched.isNotEmpty()
                } else {
                    items = uniqueFetched
                    cursor = fetched.cursor
                    hasMore = fetched.hasMore && fetched.cursor != null
                }
            }.onFailure { error ->
                errorMessage = error.message?.takeIf { it.isNotBlank() }
                    ?: "观看历史加载失败，请检查网络连接后重试。"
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

    LaunchedEffect(authenticatedMid, reloadTick) {
        if (authenticatedMid == null) return@LaunchedEffect
        fetchPage(nextCursor = null, append = false)
    }

    WatchHistoryContent(
        accountState = accountState,
        items = items,
        keyword = keyword,
        hasMore = hasMore && cursor != null,
        loading = loading,
        loadingMore = loadingMore,
        errorMessage = errorMessage,
        officialError = officialError,
        onBack = onBack,
        onKeywordChange = { keyword = it },
        onRefresh = {
            if (authenticatedMid != null && !loading) {
                reloadTick++
            }
        },
        onLoadMore = {
            val nextCursor = cursor
            if (authenticatedMid != null && !loading && !loadingMore && hasMore && nextCursor != null) {
                scope.launch {
                    fetchPage(nextCursor = nextCursor, append = true)
                }
            }
        },
        onOpenVideo = onOpenVideo,
        onOpenAuthLogin = onOpenAuthLogin,
        onOpenOfficialWeb = {
            officialError = null
            launchOfficialLibrary("history")
        },
        modifier = modifier
    )
}

@Composable
internal fun WatchHistoryContent(
    accountState: AuthAccountState,
    items: List<WatchHistoryItem>,
    keyword: String,
    hasMore: Boolean,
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
    val filteredItems = remember(items, keyword) { filterWatchHistoryItems(items, keyword) }
    val listState = rememberLazyListState()
    val isScrolled by remember(authenticated, listState) {
        derivedStateOf {
            authenticated && (listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0)
        }
    }

    MeSubpageScaffold(
        title = "历史记录",
        isScrolled = isScrolled,
        onBack = onBack,
        modifier = modifier.testTag("watch_history_screen"),
        backTestTag = "watch_history_back_button",
        onRefresh = if (authenticated) onRefresh else null,
        refreshing = loading,
        refreshContentDescription = "刷新历史记录",
        refreshTestTag = "watch_history_refresh_button"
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
                        title = "登录后查看 B 站观看历史",
                        officialButtonLabel = "在官方网页查看历史",
                        onOpenAuthLogin = onOpenAuthLogin,
                        onOpenOfficialWeb = onOpenOfficialWeb,
                        officialError = officialError,
                        loginButtonTestTag = "watch_history_login_button",
                        officialButtonTestTag = "watch_history_official_web_button"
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
                    isRefreshing = loading && items.isNotEmpty(),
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
                            .testTag("watch_history_list"),
                        contentPadding = PaddingValues(
                            start = BiliScriptSpacing.lg,
                            top = topOverlayPadding + BiliScriptSpacing.lg,
                            end = BiliScriptSpacing.lg,
                            bottom = BiliScriptSpacing.lg
                        ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        item(key = "search") {
                            MeLibrarySearchField(
                                value = keyword,
                                onValueChange = onKeywordChange,
                                placeholder = "搜索已加载的历史记录",
                                clearContentDescription = "清空历史搜索",
                                inputTestTag = "watch_history_search_input",
                                clearTestTag = "watch_history_search_clear",
                                modifier = Modifier.padding(bottom = BiliScriptSpacing.xs)
                            )
                        }

                        if (!errorMessage.isNullOrBlank()) {
                            item(key = "error") {
                                MeLibraryErrorBanner(
                                    message = errorMessage,
                                    onRetry = onRefresh,
                                    errorTestTag = "watch_history_error"
                                )
                            }
                        }

                        when {
                            loading && items.isEmpty() -> {
                                item(key = "loading") {
                                    MeLibraryLoadingIndicator()
                                }
                            }

                            filteredItems.isEmpty() && errorMessage.isNullOrBlank() -> {
                                item(key = "empty") {
                                    MeLibraryEmptyCard(
                                        message = if (keyword.isNotBlank()) "未找到匹配的历史记录" else "暂无观看历史",
                                        modifier = Modifier.testTag("watch_history_empty")
                                    )
                                }
                            }

                            else -> {
                                items(
                                    items = filteredItems,
                                    key = { it.id }
                                ) { item ->
                                    val meta = remember(item) { formatWatchHistoryMeta(item) }
                                    MeLibraryVideoCardRow(
                                        title = item.title,
                                        author = item.author,
                                        durationSec = item.durationSec,
                                        subtitleMeta = meta,
                                        onClick = { onOpenVideo(item.input) },
                                        modifier = Modifier.testTag("watch_history_item_${item.id}")
                                    )
                                }
                            }
                        }

                        if (items.isNotEmpty() && hasMore) {
                            item(key = "load_more") {
                                MeLibraryLoadMoreFooter(
                                    statusLabel = "已加载 ${items.size} 条",
                                    hasMore = true,
                                    loadingMore = loadingMore,
                                    onLoadMore = onLoadMore,
                                    indicatorTestTag = "watch_history_page_indicator",
                                    loadMoreTestTag = "watch_history_load_more"
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
