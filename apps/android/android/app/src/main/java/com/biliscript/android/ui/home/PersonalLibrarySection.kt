package com.biliscript.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.WatchLater
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.parsePersonalFolders
import com.biliscript.android.auth.parsePersonalLibraryPage
import com.biliscript.android.auth.registerAuthCommands
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.formatTimestampSeconds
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
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal enum class PersonalLibraryTab(val label: String) {
    WATCH_LATER("稍后再看"),
    FAVORITES("收藏夹"),
    SUBSCRIPTIONS("订阅合集")
}

private fun folderQueryIdentifier(folder: PersonalFolderItem): String = when (folder.kind) {
    "collected_season" -> "https://space.bilibili.com/favlist?season_id=${folder.seasonId ?: folder.id}"
    "created_folder" -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=create"
    else -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=collect"
}

@Composable
internal fun PersonalLibrarySection(
    store: ReaderStore,
    authManager: BiliAuthManager,
    onOpenVideo: (input: String) -> Unit,
    onOpenOfficialLibrary: (page: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val accountState by store.accountState.collectAsState()

    var selectedTab by rememberSaveable { mutableStateOf(PersonalLibraryTab.WATCH_LATER) }
    var keyword by rememberSaveable { mutableStateOf("") }
    var debouncedKeyword by remember { mutableStateOf("") }
    var folders by remember { mutableStateOf<List<PersonalFolderItem>>(emptyList()) }
    var foldersLoadedForMid by remember { mutableStateOf<Long?>(null) }
    var selectedFavoriteId by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedSeasonId by rememberSaveable { mutableStateOf<String?>(null) }
    var pageState by remember {
        mutableStateOf(PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null))
    }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(store.host) {
        store.host.registerAuthCommands(context)
        authManager.syncCachedStateToStore(store)
        if (authManager.hasStoredSession()) {
            authManager.probeLiveAccount(store)
        }
    }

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
            folders = emptyList()
            foldersLoadedForMid = null
            pageState = PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = null)
            errorMessage = null
        }
    }

    val favoriteFolders = remember(folders) {
        folders.filter { it.kind == "created_folder" || it.kind == "collected_folder" }
    }
    val seasonFolders = remember(folders) {
        folders.filter { it.kind == "collected_season" }
    }
    val visibleFolders = when (selectedTab) {
        PersonalLibraryTab.WATCH_LATER -> emptyList()
        PersonalLibraryTab.FAVORITES -> favoriteFolders
        PersonalLibraryTab.SUBSCRIPTIONS -> seasonFolders
    }
    val activeFolder = when (selectedTab) {
        PersonalLibraryTab.WATCH_LATER -> null
        PersonalLibraryTab.FAVORITES -> favoriteFolders.firstOrNull { it.id == selectedFavoriteId }
            ?: favoriteFolders.firstOrNull()
        PersonalLibraryTab.SUBSCRIPTIONS -> seasonFolders.firstOrNull { it.id == selectedSeasonId }
            ?: seasonFolders.firstOrNull()
    }

    suspend fun fetchPage(targetPage: Int, append: Boolean) {
        val mid = authenticatedMid ?: return
        if (append) {
            loadingMore = true
        } else {
            loading = true
        }
        errorMessage = null

        runCatching {
            var currentFolders = folders
            if (selectedTab != PersonalLibraryTab.WATCH_LATER && foldersLoadedForMid != mid) {
                val rawFolders = store.host.dispatch(
                    "queryPersonalLibrary",
                    JSONArray().put(JSONObject().put("source", "folders"))
                )
                currentFolders = parsePersonalFolders(JSONObject(rawFolders))
                folders = currentFolders
                foldersLoadedForMid = mid
            }

            val chosenFolder = when (selectedTab) {
                PersonalLibraryTab.WATCH_LATER -> null
                PersonalLibraryTab.FAVORITES -> {
                    val list = currentFolders.filter { it.kind == "created_folder" || it.kind == "collected_folder" }
                    list.firstOrNull { it.id == selectedFavoriteId } ?: list.firstOrNull()?.also {
                        selectedFavoriteId = it.id
                    }
                }
                PersonalLibraryTab.SUBSCRIPTIONS -> {
                    val list = currentFolders.filter { it.kind == "collected_season" }
                    list.firstOrNull { it.id == selectedSeasonId } ?: list.firstOrNull()?.also {
                        selectedSeasonId = it.id
                    }
                }
            }

            if (selectedTab != PersonalLibraryTab.WATCH_LATER && chosenFolder == null) {
                return@runCatching PersonalLibraryPage(items = emptyList(), hasMore = false, page = 1, totalCount = 0)
            }

            val query = JSONObject()
                .put("page", targetPage)
                .put("pageSize", 20)
            if (debouncedKeyword.isNotEmpty()) {
                query.put("keyword", debouncedKeyword)
            }
            if (selectedTab == PersonalLibraryTab.WATCH_LATER) {
                query.put("source", "watchlater")
            } else {
                query.put("source", "folder")
                query.put("folder", folderQueryIdentifier(requireNotNull(chosenFolder)))
            }

            val raw = store.host.dispatch("queryPersonalLibrary", JSONArray().put(query))
            parsePersonalLibraryPage(JSONObject(raw))
        }.onSuccess { fetched ->
            pageState = if (append) {
                val existingKeys = pageState.items.mapTo(HashSet()) { it.bvid }
                val merged = pageState.items + fetched.items.filterNot { it.bvid in existingKeys }
                fetched.copy(items = merged)
            } else {
                fetched
            }
        }.onFailure { error ->
            errorMessage = error.message?.takeIf { it.isNotBlank() } ?: "个人片单加载失败，请检查网络连接后重试。"
        }

        if (append) {
            loadingMore = false
        } else {
            loading = false
        }
    }

    LaunchedEffect(authenticatedMid, selectedTab, activeFolder?.id, debouncedKeyword, reloadTick) {
        if (authenticatedMid == null) return@LaunchedEffect
        fetchPage(targetPage = 1, append = false)
    }

    PersonalLibraryContent(
        accountState = accountState,
        selectedTab = selectedTab,
        folders = visibleFolders,
        selectedFolderId = activeFolder?.id,
        keyword = keyword,
        pageState = pageState,
        loading = loading,
        loadingMore = loadingMore,
        errorMessage = errorMessage,
        onSelectTab = { next -> selectedTab = next },
        onSelectFolder = { folder ->
            when (selectedTab) {
                PersonalLibraryTab.FAVORITES -> selectedFavoriteId = folder.id
                PersonalLibraryTab.SUBSCRIPTIONS -> selectedSeasonId = folder.id
                PersonalLibraryTab.WATCH_LATER -> Unit
            }
        },
        onKeywordChange = { keyword = it },
        onRefresh = {
            if (authenticatedMid != null) {
                foldersLoadedForMid = null
                reloadTick++
            }
        },
        onLoadMore = {
            if (!loading && !loadingMore && pageState.hasMore) {
                scope.launch {
                    fetchPage(targetPage = pageState.page + 1, append = true)
                }
            }
        },
        onOpenVideo = onOpenVideo,
        onOpenOfficialLibrary = onOpenOfficialLibrary,
        onOpenAuthLogin = onOpenAuthLogin
    )
}

@Composable
internal fun PersonalLibraryContent(
    accountState: AuthAccountState,
    selectedTab: PersonalLibraryTab,
    folders: List<PersonalFolderItem>,
    selectedFolderId: String?,
    keyword: String,
    pageState: PersonalLibraryPage,
    loading: Boolean,
    loadingMore: Boolean,
    errorMessage: String?,
    onSelectTab: (PersonalLibraryTab) -> Unit,
    onSelectFolder: (PersonalFolderItem) -> Unit,
    onKeywordChange: (String) -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenOfficialLibrary: (page: String) -> Unit,
    onOpenAuthLogin: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    if (accountState !is AuthAccountState.Authenticated) {
        Column(
            modifier = Modifier.testTag("personal_library_anonymous"),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
        ) {
            BiliSectionHeader(title = "个人片单")
            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "登录 B 站以解锁 AI 字幕与个人片单",
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                BiliPrimaryButton(
                    text = "立即登录",
                    onClick = onOpenAuthLogin,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("personal_library_login_button")
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                ) {
                    BiliSecondaryButton(
                        text = "稍后再看",
                        onClick = { onOpenOfficialLibrary("watchlater") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.WatchLater,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_library_watchlater")
                    )
                    BiliSecondaryButton(
                        text = "收藏与订阅",
                        onClick = { onOpenOfficialLibrary("space") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Rounded.BookmarkBorder,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        },
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_library_space")
                    )
                }
            }
        }
        return
    }

    Column(
        modifier = Modifier.testTag("personal_library_authenticated"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
    ) {
        BiliSectionHeader(
            title = "个人片单",
            trailing = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
                ) {
                    BiliStatusDot(label = accountState.uname, tone = BiliStatusTone.SUCCESS)
                    BiliTouchIconButton(
                        onClick = onRefresh,
                        contentDescription = "刷新个人片单",
                        busy = loading,
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("personal_library_refresh_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        )

        BiliSegmentedControl(
            options = PersonalLibraryTab.entries.map { BiliSegmentOption(it, it.label) },
            selected = selectedTab,
            onSelect = onSelectTab,
            modifier = Modifier.testTag("personal_library_tabs")
        )

        if (folders.isNotEmpty()) {
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("personal_library_folder_chips"),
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
                            .testTag("personal_library_folder_${folder.id}"),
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

        OutlinedTextField(
            value = keyword,
            onValueChange = onKeywordChange,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("personal_library_search_input"),
            singleLine = true,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
            placeholder = {
                Text(
                    text = "筛选${selectedTab.label}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textFaint
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(20.dp)
                )
            },
            trailingIcon = if (keyword.isNotEmpty()) {
                {
                    BiliTouchIconButton(
                        onClick = { onKeywordChange("") },
                        contentDescription = "清空片单筛选",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("personal_library_search_clear")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            } else {
                null
            },
            shape = RoundedCornerShape(BiliScriptRadius.md),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.card,
                unfocusedContainerColor = colors.card,
                focusedBorderColor = colors.accent,
                unfocusedBorderColor = colors.border,
                cursorColor = colors.accent
            )
        )

        BiliSurfaceCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(0.dp)
        ) {
            when {
                loading && pageState.items.isEmpty() -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(BiliScriptSpacing.xl),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(22.dp),
                            strokeWidth = 2.dp,
                            color = colors.accent
                        )
                    }
                }

                !errorMessage.isNullOrBlank() && pageState.items.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(BiliScriptSpacing.lg),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                    ) {
                        Text(
                            text = errorMessage,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.danger,
                            modifier = Modifier.testTag("personal_library_error")
                        )
                        BiliSecondaryButton(
                            text = "重试",
                            onClick = onRefresh
                        )
                    }
                }

                pageState.items.isEmpty() -> {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(BiliScriptSpacing.lg)
                            .testTag("personal_library_empty")
                    ) {
                        Text(
                            text = if (keyword.isNotBlank()) "未找到匹配视频" else "当前${selectedTab.label}暂无视频",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textSecondary
                        )
                    }
                }

                else -> {
                    pageState.items.forEachIndexed { index, item ->
                        if (index > 0) {
                            HorizontalDivider(
                                color = colors.border,
                                thickness = 1.dp,
                                modifier = Modifier.padding(horizontal = BiliScriptSpacing.lg)
                            )
                        }
                        PersonalLibraryVideoRow(
                            item = item,
                            onClick = { onOpenVideo(item.input) }
                        )
                    }
                }
            }

            if (pageState.items.isNotEmpty() && (pageState.hasMore || pageState.page > 1)) {
                HorizontalDivider(color = colors.border, thickness = 1.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    val countLabel = if (pageState.totalCount != null && pageState.totalCount > 0) {
                        "已加载 ${pageState.items.size} / ${pageState.totalCount} · 第 ${pageState.page} 页"
                    } else {
                        "已加载 ${pageState.items.size} · 第 ${pageState.page} 页"
                    }
                    Text(
                        text = countLabel,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint,
                        modifier = Modifier.testTag("personal_library_page_indicator")
                    )
                    if (pageState.hasMore) {
                        BiliSecondaryButton(
                            text = "加载更多",
                            onClick = onLoadMore,
                            busy = loadingMore,
                            modifier = Modifier.testTag("personal_library_load_more")
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PersonalLibraryVideoRow(
    item: PersonalLibraryItem,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.md)
            .testTag("personal_library_item_${item.bvid}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
        ) {
            Text(
                text = item.title,
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
            ) {
                if (item.author.isNotBlank()) {
                    Text(
                        text = item.author,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                }
                if (item.durationSec > 0) {
                    Text(
                        text = formatTimestampSeconds(item.durationSec.toDouble()),
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint
                    )
                }
            }
        }
        Icon(
            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = colors.textFaint,
            modifier = Modifier.size(20.dp)
        )
    }
}
