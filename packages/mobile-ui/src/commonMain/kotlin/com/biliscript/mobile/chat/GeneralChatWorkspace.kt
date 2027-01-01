package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.safeTopPadding

internal val LocalVideoHistory = compositionLocalOf<(() -> Unit)?> { null }

internal class ConversationDrawerState(
    private val videoKey: String?,
    expanded: MutableState<Boolean>,
    filter: MutableState<Boolean>
) {
    var open by expanded
        internal set
    var currentVideoOnly by filter
        internal set
    val videoScope get() = videoKey?.takeIf { currentVideoOnly && it.isNotBlank() }
}

@Composable
internal fun rememberConversationDrawerState(videoKey: String?): ConversationDrawerState {
    val expanded = rememberSaveable { mutableStateOf(false) }
    val filter = rememberSaveable(videoKey) { mutableStateOf(false) }
    return remember(videoKey, expanded, filter) { ConversationDrawerState(videoKey, expanded, filter) }
}

@Composable
internal fun GeneralChatWorkspace(
    title: String,
    items: List<ConversationEntry>,
    currentId: String?,
    query: String,
    onQueryChange: (String) -> Unit,
    onNew: () -> Unit,
    onOpen: (ConversationEntry) -> Unit,
    itemActions: @Composable (ConversationEntry) -> Unit,
    modifier: Modifier = Modifier,
    historyBusy: Boolean = false,
    historyError: String? = null,
    videoKey: String? = null,
    onOpenHistory: (() -> Unit)? = null,
    onCloseHistory: (() -> Unit)? = null,
    handleBack: (@Composable (Boolean, () -> Unit) -> Unit)? = null,
    drawer: ConversationDrawerState = rememberConversationDrawerState(videoKey),
    blurSupported: Boolean = true,
    showCloseButton: Boolean = true,
    historyEmptyMessage: String? = null,
    headerFeedback: (@Composable () -> Unit)? = null,
    headerAction: (@Composable () -> Unit)? = null,
    readOnlyArchive: Boolean = false,
    showNewConversation: Boolean = true,
    content: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val preferences = LocalVisualPreferences.current
    val blurBackground = blurSupported && !colors.isEditorial && !preferences.opaque && !preferences.reducedMotion
    val opened by rememberUpdatedState(onOpenHistory)
    LaunchedEffect(drawer.open) {
        if (drawer.open) {
            keyboard?.hide()
            opened?.invoke()
        }
    }

    fun finishClose() {
        if (!drawer.open) return
        drawer.open = false
        drawer.currentVideoOnly = false
        if (query.isNotEmpty()) onQueryChange("")
        keyboard?.hide()
        onCloseHistory?.invoke()
    }

    ChatHistoryDrawer(
        open = drawer.open,
        onSettled = { if (it) drawer.open = true else finishClose() },
        reducedMotion = preferences.reducedMotion,
        blurBackground = blurBackground,
        modifier = modifier,
        handleBack = handleBack,
        drawerContent = { close ->
            // 导航可能在关合动画前移除本页，必须在保存页面状态前提交关闭。
            fun leave() {
                finishClose()
                close()
            }
            ModalDrawerSheet(
                drawerContainerColor = if (blurBackground) colors.canvas.copy(alpha = 0.76f) else colors.canvas,
                drawerContentColor = colors.textPrimary,
                drawerTonalElevation = 0.dp,
                drawerShape = RoundedCornerShape(
                    topEnd = BiliScriptRadius.xl,
                    bottomEnd = BiliScriptRadius.xl
                ),
                windowInsets = WindowInsets.ime,
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(0.84f)
                    .widthIn(max = 360.dp)
                    .testTag("unified_chat_history_drawer")
            ) {
                ChatArchive(
                    items = items,
                    query = query,
                    onQueryChange = onQueryChange,
                    onOpen = { leave(); onOpen(it) },
                    itemActions = itemActions,
                    currentId = currentId,
                    loading = historyBusy,
                    error = historyError,
                    emptyMessage = historyEmptyMessage,
                    videoKey = videoKey,
                    currentVideoOnly = drawer.currentVideoOnly,
                    onFilter = if (videoKey.isNullOrBlank()) null else ({ drawer.currentVideoOnly = it }),
                    onNewConversation = videoKey?.let { { leave(); onNew() } },
                    onClose = if (showCloseButton) close else null
                )
            }
        }
    ) { open ->
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("unified_chat_screen"),
            color = colors.canvas
        ) {
            val openHistory = {
                keyboard?.hide()
                open()
            }
            if (videoKey != null) {
                CompositionLocalProvider(LocalVideoHistory provides openHistory) { content() }
            } else {
                GeneralChatPage(title, openHistory, onNew, headerAction, readOnlyArchive, showNewConversation) { panel ->
                    Box(panel) { content() }
                }
                headerFeedback?.invoke()
            }
        }
    }
}

@Composable
private fun GeneralChatPage(
    title: String,
    onOpenHistory: () -> Unit,
    onNew: () -> Unit,
    headerAction: (@Composable () -> Unit)?,
    readOnlyArchive: Boolean = false,
    showNewConversation: Boolean = true,
    content: @Composable (Modifier) -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        ChatWorkspaceTopBar(
            onOpenHistory = onOpenHistory,
            onNewConversation = onNew,
            headerAction = headerAction,
            newConversationLabel = if (readOnlyArchive) "返回通用对话" else "新起一段",
            showNewConversation = showNewConversation,
            modifier = Modifier.safeTopPadding()
        ) {
            Text(
                text = title.ifBlank { "对话" },
                style = BiliScriptTheme.typography.strongTitle,
                color = BiliScriptTheme.colors.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = if (headerAction == null) 0.dp else BiliScriptTouchMin + BiliScriptSpacing.detail)
                    .testTag("unified_chat_top_title")
            )
        }
        if (readOnlyArchive) {
            Surface(
                color = BiliScriptTheme.colors.surface2,
                shape = RoundedCornerShape(BiliScriptRadius.md),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                    .testTag("general_archive_readonly_banner")
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "旧通用对话仅支持查看与删除",
                        style = MaterialTheme.typography.bodySmall,
                        color = BiliScriptTheme.colors.textSecondary,
                        modifier = Modifier.weight(1f)
                    )
                    BiliSecondaryButton(
                        text = "返回通用对话",
                        onClick = onNew,
                        modifier = Modifier.testTag("general_archive_return_button")
                    )
                }
            }
        }
        content(
            Modifier.weight(1f)
                .fillMaxWidth()
                .padding(bottom = LocalBottomOverlayPadding.current)
                .imePadding()
        )
    }
}

@Composable
internal fun ConversationDeleteButton(item: ConversationEntry, onDelete: () -> Unit) {
    BiliTouchIconButton(
        onClick = onDelete,
        contentDescription = "删除对话：${item.title.ifBlank { item.id }}",
        tint = BiliScriptTheme.colors.textFaint,
        modifier = Modifier.testTag("unified_chat_delete_${item.id}")
    ) {
        Icon(ReaderIcons.delete, contentDescription = null, modifier = Modifier.size(18.dp))
    }
}

@Composable
internal fun LazyItemScope.GeneralChatEmpty(
    hint: String? = null,
    unconfigured: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = Modifier
            .fillParentMaxSize()
            .padding(horizontal = BiliScriptSpacing.detail)
            .testTag("chat_empty_general"),
        contentAlignment = Alignment.Center
    ) {
        if (unconfigured != null) {
            unconfigured()
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Text(
                    text = "有什么可以帮你？",
                    style = MaterialTheme.typography.headlineSmall,
                    color = colors.textPrimary,
                    textAlign = TextAlign.Center
                )
                if (hint != null) {
                    Text(
                        text = hint,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary,
                        textAlign = TextAlign.Center
                    )
                }
            }
        }
    }
}
