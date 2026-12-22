package com.biliscript.android.ui.me

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import android.view.KeyEvent
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.Layout
import com.biliscript.android.ui.navigation.CtrlShortcut
import kotlinx.coroutines.launch
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import com.biliscript.android.libraryEntry
import com.biliscript.android.RESULT_BILI_RISK
import com.biliscript.android.libraryIntent
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.VideoCoverThumbnail
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalOpenInReader
import com.biliscript.android.ui.navigation.formatTimestampSeconds
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliFloatingNavCircleButton
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliLazyVerticalGrid
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.fullWidthItem
import com.biliscript.android.ui.theme.tabularNumberStyle

internal fun folderQueryIdentifier(folder: PersonalFolderItem): String = when (folder.kind) {
    "collected_season" -> "https://space.bilibili.com/favlist?season_id=${folder.seasonId ?: folder.id}"
    "created_folder" -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=create"
    else -> "https://space.bilibili.com/favlist?fid=${folder.id}&ftype=collect"
}

@Composable
internal fun rememberOfficialLibraryLauncher(
    store: ReaderStore,
    onOpenVideo: (input: String) -> Unit,
    onError: (String) -> Unit
): (page: String) -> Unit {
    val context = LocalContext.current
    val settings by store.settings.collectAsState()
    val latestSettings by rememberUpdatedState(settings)
    val latestOnOpenVideo by rememberUpdatedState(onOpenVideo)
    val latestOnError by rememberUpdatedState(onError)

    val launcher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_BILI_RISK) store.authManager.requests.pause()
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val selectedVideo = result.data?.getStringExtra("video")?.takeIf { it.isNotBlank() }
            ?: return@rememberLauncherForActivityResult
        latestOnOpenVideo(selectedVideo)
    }

    return remember(context, launcher) {
        { page: String ->
            if (libraryEntry(page) == null) {
                latestOnError("暂不支持该官方片单入口，请从页面按钮重新打开。")
            } else {
                runCatching {
                    launcher.launch(
                        libraryIntent(
                            context = context,
                            page = page,
                            settings = latestSettings
                        )
                    )
                }.onFailure {
                    latestOnError("无法打开官方片单页面，请稍后重试。")
                }
            }
        }
    }
}

@Composable
internal fun MeSubpageScaffold(
    title: String,
    isScrolled: Boolean,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    backTestTag: String? = null,
    onRefresh: (() -> Unit)? = null,
    refreshing: Boolean = false,
    refreshContentDescription: String = "刷新",
    refreshTestTag: String? = null,
    content: @Composable (topOverlayPadding: Dp) -> Unit
) {
    if (onRefresh != null && !refreshing) CtrlShortcut(KeyEvent.KEYCODE_R, refreshContentDescription, onRefresh)
    BiliSubpageScaffold(
        title = title,
        isScrolled = isScrolled,
        modifier = modifier,
        onBack = onBack,
        backButtonTestTag = backTestTag,
        trailing = if (onRefresh != null) {
            {
                BiliFloatingNavCircleButton(
                    onClick = onRefresh,
                    contentDescription = refreshContentDescription,
                    enabled = !refreshing,
                    busy = refreshing,
                    icon = Icons.Outlined.Refresh,
                    modifier = if (!refreshTestTag.isNullOrEmpty()) {
                        Modifier.testTag(refreshTestTag)
                    } else {
                        Modifier
                    }
                )
            }
        } else {
            null
        },
        content = content
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MeLibraryGrid(
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    topOverlayPadding: Dp,
    gridState: LazyGridState,
    listTestTag: String,
    header: @Composable (Modifier) -> Unit,
    emptyContent: (@Composable () -> Unit)?,
    content: LazyGridScope.() -> Unit
) {
    val state = rememberPullToRefreshState()
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(state, isRefreshing) {
        if (isRefreshing) return@LaunchedEffect
        snapshotFlow { state.distanceFraction > 1f && !state.isAnimating }.collect { ready ->
            if (ready) haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        }
    }
    val focus = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    CtrlShortcut(KeyEvent.KEYCODE_F, "搜索片单") {
        scope.launch {
            gridState.scrollToItem(0)
            focus.requestFocus()
        }
    }
    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = onRefresh,
        state = state,
        modifier = Modifier.fillMaxSize(),
        indicator = {
            PullToRefreshDefaults.Indicator(
                state = state,
                isRefreshing = isRefreshing,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = topOverlayPadding)
            )
        }
    ) {
        BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
            val topPadding = topOverlayPadding + BiliScriptSpacing.group
            val bottomPadding = LocalBottomOverlayPadding.current + BiliScriptSpacing.group
            val contentHeight = (maxHeight - topPadding - bottomPadding).coerceAtLeast(0.dp)
            BiliLazyVerticalGrid(
                minCellWidth = 320.dp,
                state = gridState,
                modifier = Modifier.fillMaxSize().testTag(listTestTag),
                contentPadding = PaddingValues(
                    start = BiliScriptTheme.pageGutter,
                    top = topPadding,
                    end = BiliScriptTheme.pageGutter,
                    bottom = bottomPadding
                )
            ) {
                fullWidthItem(key = "header") {
                    MeLibraryGridHeader(contentHeight, emptyContent) {
                        header(Modifier.focusRequester(focus))
                    }
                }
                if (emptyContent == null) content()
            }
        }
    }
}

@Composable
private fun MeLibraryGridHeader(
    contentHeight: Dp,
    emptyContent: (@Composable () -> Unit)?,
    header: @Composable () -> Unit
) {
    Layout(
        modifier = Modifier.heightIn(min = if (emptyContent != null) contentHeight else 0.dp),
        content = {
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)) { header() }
            if (emptyContent != null) Box { emptyContent() }
        }
    ) { measurables, constraints ->
        val looseHeight = constraints.copy(minHeight = 0)
        val controls = measurables.first().measure(looseHeight)
        val empty = measurables.getOrNull(1)?.measure(looseHeight)
        val bodyHeight = empty?.let { it.height + 2 * BiliScriptSpacing.item.roundToPx() } ?: 0
        val height = constraints.constrainHeight(controls.height + bodyHeight)
        layout(constraints.maxWidth, height) {
            controls.placeRelative(0, 0)
            empty?.placeRelative(0, controls.height + (height - controls.height - empty.height) / 2)
        }
    }
}

@Composable
internal fun MeLoginRequiredContent(
    topOverlayPadding: Dp,
    title: String,
    officialButtonLabel: String,
    onOpenAuthLogin: () -> Unit,
    onOpenOfficialWeb: () -> Unit,
    officialError: String? = null,
    loginButtonTestTag: String = "me_login_required_button",
    officialButtonTestTag: String = "me_official_web_button"
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .biliVerticalScroll()
            .padding(
                start = BiliScriptTheme.pageGutter,
                top = topOverlayPadding + BiliScriptSpacing.group,
                end = BiliScriptTheme.pageGutter,
                bottom = BiliScriptSpacing.group
            )
            .wrapContentHeight()
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = colors.textPrimary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        BiliPrimaryButton(
            text = "登录 B 站",
            onClick = onOpenAuthLogin,
            modifier = Modifier
                .fillMaxWidth()
                .testTag(loginButtonTestTag)
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        BiliSecondaryButton(
            text = officialButtonLabel,
            onClick = onOpenOfficialWeb,
            leadingIcon = {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp)
                )
            },
            modifier = Modifier
                .fillMaxWidth()
                .testTag(officialButtonTestTag)
        )
        if (!officialError.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Text(
                text = officialError,
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        }
    }
}

@Composable
internal fun MeAccountRefreshingCard(
    modifier: Modifier = Modifier
) {
    BiliSurfaceCard(modifier = modifier.fillMaxWidth()) {
        BiliStatusDot(label = "正在同步账号状态", tone = BiliStatusTone.ACCENT)
    }
}

@Composable
internal fun MeLibrarySearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    clearContentDescription: String,
    inputTestTag: String,
    clearTestTag: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    BiliInputField(
        value = value,
        onValueChange = onValueChange,
        placeholder = placeholder,
        inputTestTag = inputTestTag,
        modifier = modifier,
        minHeight = 46.dp,
        leading = {
            Icon(
                imageVector = Icons.Outlined.Search,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(19.dp)
            )
        },
        trailing = if (value.isNotEmpty()) {
            {
                BiliTouchIconButton(
                    onClick = { onValueChange("") },
                    contentDescription = clearContentDescription,
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag(clearTestTag)
                ) {
                    Icon(
                        imageVector = Icons.Outlined.Close,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        } else {
            null
        }
    )
}

@Composable
internal fun Modifier.libraryVideoActions(input: String, onClick: () -> Unit): Modifier {
    val openInReader = LocalOpenInReader.current
    var showMenu by remember(input) { mutableStateOf(false) }
    if (showMenu && openInReader != null) {
        BiliConfirmDialog(
            title = "打开视频",
            message = "仅本次使用应用内阅读器，保留默认打开方式。",
            confirmLabel = "在 BiliScript 内打开",
            onConfirm = { showMenu = false; openInReader(input) },
            onDismiss = { showMenu = false }
        )
    }
    return combinedClickable(
        role = Role.Button,
        onClick = onClick,
        onLongClickLabel = "在 BiliScript 内打开",
        onLongClick = if (openInReader != null) ({ showMenu = true }) else null
    )
}

@Composable
internal fun MeLibraryVideoCardRow(
    input: String,
    title: String,
    author: String,
    durationSec: Int,
    coverUrl: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    progressSec: Int? = null,
    partTitle: String? = null,
    subtitleMeta: String? = null
) {
    val colors = BiliScriptTheme.colors
    BiliSurfaceCard(
        modifier = modifier.fillMaxWidth().libraryVideoActions(input, onClick),
        contentPadding = PaddingValues(0.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(BiliScriptSpacing.item),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            LibraryCover(coverUrl, durationSec, progressSec, Modifier.fillMaxWidth(0.4f))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
                if (!partTitle.isNullOrBlank()) {
                    Text(
                        text = partTitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (author.isNotBlank()) {
                    Text(
                        text = author,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (!subtitleMeta.isNullOrBlank()) {
                    Text(
                        text = subtitleMeta,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

@Composable
private fun LibraryCover(coverUrl: String?, durationSec: Int, progressSec: Int?, modifier: Modifier) {
    val colors = BiliScriptTheme.colors
    val radius = BiliScriptRadius.sm
    Box(modifier.aspectRatio(16f / 9f).clip(RoundedCornerShape(radius))) {
        VideoCoverThumbnail(coverUrl, radius, Modifier.matchParentSize())
        if (durationSec <= 0) return@Box
        val total = formatTimestampSeconds(durationSec.toDouble())
        val watched = progressSec?.coerceIn(0, durationSec)
        val label = if (watched != null) "${formatTimestampSeconds(watched.toDouble())} / $total" else total
        Text(
            text = label,
            style = tabularNumberStyle(MaterialTheme.typography.labelSmall),
            color = colors.onCoverBadge,
            textAlign = TextAlign.End,
            maxLines = 2,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(BiliScriptSpacing.detail)
                .background(colors.coverBadge, RoundedCornerShape(BiliScriptRadius.xs))
                .padding(horizontal = BiliScriptSpacing.detail)
        )
        if (watched != null && watched > 0) {
            Box(
                Modifier.align(Alignment.BottomStart)
                    .fillMaxWidth(watched.toFloat() / durationSec)
                    .height(2.dp)
                    .background(colors.accent)
            )
        }
    }
}

@Composable
internal fun MeLibraryErrorBanner(
    message: String,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    errorTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.warnSoft)
            .padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = colors.warn,
            modifier = if (errorTestTag != null) Modifier.testTag(errorTestTag) else Modifier
        )
        BiliSecondaryButton(
            text = "重试",
            onClick = onRetry
        )
    }
}

@Composable
internal fun MeLibraryLoadingIndicator(
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = BiliScriptSpacing.section),
        contentAlignment = Alignment.Center
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(22.dp),
            strokeWidth = 2.dp,
            color = colors.accent
        )
    }
}

@Composable
internal fun MeLibraryLoadMoreFooter(
    statusLabel: String,
    hasMore: Boolean,
    loadingMore: Boolean,
    onLoadMore: () -> Unit,
    modifier: Modifier = Modifier,
    indicatorTestTag: String? = null,
    loadMoreTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(
            text = statusLabel,
            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
            color = colors.textFaint,
            modifier = if (indicatorTestTag != null) Modifier.testTag(indicatorTestTag) else Modifier
        )
        if (hasMore) {
            BiliSecondaryButton(
                text = "加载更多",
                onClick = onLoadMore,
                busy = loadingMore,
                modifier = if (loadMoreTestTag != null) Modifier.testTag(loadMoreTestTag) else Modifier
            )
        }
    }
}
