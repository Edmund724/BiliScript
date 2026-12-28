package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.safeTopPadding

internal val LocalVideoHistory = compositionLocalOf<(() -> Unit)?> { null }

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
    headerAction: (@Composable () -> Unit)? = null,
    content: @Composable () -> Unit
) {
    var currentVideoOnly by rememberSaveable(videoKey) { mutableStateOf(false) }
    ChatWorkspaceDrawer(
        modifier = modifier,
        onOpenHistory = onOpenHistory,
        handleBack = handleBack,
        onCloseHistory = {
            currentVideoOnly = false
            if (query.isNotEmpty()) onQueryChange("")
            onCloseHistory?.invoke()
        },
        drawerContent = { _, close ->
            ChatArchive(
                items = items,
                query = query,
                onQueryChange = onQueryChange,
                onOpen = {
                    close()
                    onOpen(it)
                },
                itemActions = itemActions,
                currentId = currentId,
                loading = historyBusy,
                error = historyError,
                videoKey = videoKey,
                currentVideoOnly = currentVideoOnly,
                onFilter = videoKey?.let { { enabled -> currentVideoOnly = enabled } },
                onNewConversation = videoKey?.let { { close(); onNew() } },
                onClose = close
            )
        }
    ) { openHistory ->
        if (videoKey != null) {
            CompositionLocalProvider(LocalVideoHistory provides openHistory) { content() }
        } else GeneralChatPage(title, openHistory, onNew, headerAction) { panel ->
            Box(panel) { content() }
        }
    }
}

@Composable
internal fun ChatWorkspaceDrawer(
    modifier: Modifier,
    onOpenHistory: (() -> Unit)?,
    onCloseHistory: () -> Unit,
    blurSupported: Boolean = true,
    handleBack: (@Composable (Boolean, () -> Unit) -> Unit)? = null,
    drawerContent: @Composable (open: Boolean, close: () -> Unit) -> Unit,
    content: @Composable (openHistory: () -> Unit) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val preferences = LocalVisualPreferences.current
    val blurBackground = blurSupported && !colors.isEditorial && !preferences.opaque && !preferences.reducedMotion
    var drawerOpen by rememberSaveable { mutableStateOf(false) }
    var wasDrawerOpen by remember { mutableStateOf(false) }
    val opened by rememberUpdatedState(onOpenHistory)
    val closed by rememberUpdatedState(onCloseHistory)
    LaunchedEffect(drawerOpen) {
        if (drawerOpen) {
            wasDrawerOpen = true
            keyboard?.hide()
            opened?.invoke()
        } else if (wasDrawerOpen) {
            wasDrawerOpen = false
            keyboard?.hide()
            closed()
        }
    }

    ChatHistoryDrawer(
        open = drawerOpen,
        onSettled = { drawerOpen = it },
        reducedMotion = preferences.reducedMotion,
        blurBackground = blurBackground,
        modifier = modifier,
        handleBack = handleBack,
        drawerContent = { close ->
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
                drawerContent(drawerOpen, close)
            }
        }
    ) { open ->
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("unified_chat_screen"),
            color = colors.canvas
        ) {
            content {
                keyboard?.hide()
                open()
            }
        }
    }
}

@Composable
internal fun GeneralChatPage(
    title: String,
    onOpenHistory: () -> Unit,
    onNew: () -> Unit,
    headerAction: (@Composable () -> Unit)?,
    content: @Composable (Modifier) -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        ChatWorkspaceTopBar(
            onOpenHistory = onOpenHistory,
            onNewConversation = onNew,
            headerAction = headerAction,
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
