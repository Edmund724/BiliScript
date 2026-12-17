package com.biliscript.android.ui.chat

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.NorthEast
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedTransparencyEnabled
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun UnifiedChatTab(
    controller: UnifiedChatController,
    onOpenVideoDetails: (input: String, clipKey: String, initialTab: String) -> Unit,
    onJumpToBilibili: (clipRawJson: JSONObject, seconds: Double?) -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    val colors = BiliScriptTheme.colors
    val scope = rememberCoroutineScope()
    val keyboard = LocalSoftwareKeyboardController.current
    val uiState by controller.state.collectAsState()

    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val blurBackground = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        !colors.isEditorial &&
        !rememberBiliHighContrastEnabled() &&
        !rememberBiliReducedTransparencyEnabled() &&
        !rememberBiliReducedMotionEnabled()
    var drawerWidthPx by remember { mutableIntStateOf(0) }
    var wasDrawerOpen by remember { mutableStateOf(false) }
    val latestSearchQuery by rememberUpdatedState(uiState.conversationSearchQuery)

    LaunchedEffect(drawerState.currentValue) {
        when (drawerState.currentValue) {
            DrawerValue.Open -> {
                wasDrawerOpen = true
                keyboard?.hide()
                controller.refreshAllConversations()
            }
            DrawerValue.Closed -> {
                if (wasDrawerOpen) {
                    wasDrawerOpen = false
                    keyboard?.hide()
                    if (latestSearchQuery.isNotEmpty()) {
                        controller.updateConversationSearchQuery("")
                    }
                }
            }
        }
    }

    BackHandler(enabled = drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }

    val filteredConversations = remember(uiState.allConversations, uiState.conversationSearchQuery) {
        val query = uiState.conversationSearchQuery.trim()
        if (query.isEmpty()) {
            uiState.allConversations
        } else {
            uiState.allConversations.filter { item ->
                item.title.contains(query, ignoreCase = true) ||
                    item.contextTitle.contains(query, ignoreCase = true) ||
                    item.contextUrl.contains(query, ignoreCase = true)
            }
        }
    }

    ModalNavigationDrawer(
        drawerState = drawerState,
        scrimColor = if (blurBackground) colors.scrim.copy(alpha = colors.scrim.alpha * 0.45f) else colors.scrim,
        modifier = modifier,
        drawerContent = {
            ModalDrawerSheet(
                drawerContainerColor = if (blurBackground) colors.canvas.copy(alpha = 0.76f) else colors.canvas,
                drawerContentColor = colors.textPrimary,
                drawerTonalElevation = 0.dp,
                drawerShape = RoundedCornerShape(
                    topEnd = BiliScriptRadius.xl,
                    bottomEnd = BiliScriptRadius.xl
                ),
                windowInsets = WindowInsets(0, 0, 0, 0),
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth(0.84f)
                    .widthIn(max = 360.dp)
                    .onSizeChanged { drawerWidthPx = it.width }
                    .testTag("unified_chat_history_drawer")
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .statusBarsPadding()
                            .padding(
                                horizontal = BiliScriptTheme.pageGutter,
                                vertical = BiliScriptSpacing.item
                            ),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        BiliSectionHeader(
                            title = "全部对话",
                            trailing = if (filteredConversations.isNotEmpty()) {
                                {
                                    Text(
                                        text = "${filteredConversations.size}",
                                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                                        color = colors.textFaint
                                    )
                                }
                            } else {
                                null
                            }
                        )

                        BiliInputField(
                            value = uiState.conversationSearchQuery,
                            onValueChange = controller::updateConversationSearchQuery,
                            placeholder = "搜索对话或视频标题",
                            inputTestTag = "unified_chat_drawer_search",
                            minHeight = 46.dp,
                            leading = {
                                Icon(
                                    imageVector = Icons.Outlined.Search,
                                    contentDescription = null,
                                    tint = colors.textFaint,
                                    modifier = Modifier.size(19.dp)
                                )
                            },
                            trailing = if (uiState.conversationSearchQuery.isNotEmpty()) {
                                {
                                    BiliTouchIconButton(
                                        onClick = { controller.updateConversationSearchQuery("") },
                                        contentDescription = "清空搜索",
                                        tint = colors.textSecondary,
                                        modifier = Modifier.testTag("unified_chat_drawer_search_clear")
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

                        BiliPrimaryButton(
                            text = "新建通用对话",
                            onClick = {
                                keyboard?.hide()
                                scope.launch { drawerState.close() }
                                controller.startNewGeneralConversation()
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Outlined.Add,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("drawer_new_general_chat_button")
                        )
                    }

                    BiliLazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .imePadding()
                            .testTag("unified_chat_drawer_list"),
                        contentPadding = PaddingValues(BiliScriptTheme.pageGutter),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        if (uiState.conversationsLoading && filteredConversations.isEmpty()) {
                            item(key = "drawer_loading") {
                                Box(
                                    modifier = Modifier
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
                        } else if (filteredConversations.isEmpty()) {
                            item(key = "drawer_empty") {
                                BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = if (uiState.conversationSearchQuery.isNotBlank()) {
                                            "没有找到匹配的对话。"
                                        } else {
                                            "暂无历史对话。"
                                        },
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textSecondary
                                    )
                                }
                            }
                        } else {
                            items(
                                items = filteredConversations,
                                key = { item -> "${item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }}:${item.id}" }
                            ) { item ->
                                val itemContextKey = item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }
                                val isSelected = item.id == uiState.activeConversationId &&
                                    itemContextKey == uiState.contextKey
                                UnifiedConversationDrawerRow(
                                    item = item,
                                    selected = isSelected,
                                    onSelect = {
                                        keyboard?.hide()
                                        scope.launch { drawerState.close() }
                                        controller.openConversation(item)
                                    },
                                    onDelete = { controller.deleteConversation(item) }
                                )
                            }
                        }
                    }
                }
            }
        }
    ) {
        val backdrop = if (blurBackground) {
            Modifier.graphicsLayer {
                val offset = drawerState.currentOffset
                val progress = if (drawerWidthPx > 0 && offset.isFinite()) {
                    (1f + offset / drawerWidthPx).coerceIn(0f, 1f)
                } else 0f
                val radius = 14.dp.toPx() * progress
                renderEffect = if (radius > 0f) BlurEffect(radius, radius, TileMode.Clamp) else null
            }
        } else Modifier
        Surface(
            modifier = backdrop
                .fillMaxSize()
                .testTag("unified_chat_screen"),
            color = colors.canvas
        ) {
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                val context = LocalContext.current
                val configuration = LocalConfiguration.current
                val isHalfScreen = remember(context, configuration, maxHeight) {
                    context.findActivity()?.isInMultiWindowMode == true || maxHeight < 560.dp
                }
                Column(modifier = Modifier.fillMaxSize()) {
                // Seamless canvas top bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .statusBarsPadding()
                        .padding(
                            horizontal = BiliScriptSpacing.related,
                            vertical = BiliScriptSpacing.detail
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    BiliTouchIconButton(
                        onClick = {
                            keyboard?.hide()
                            scope.launch { drawerState.open() }
                        },
                        contentDescription = "全部对话",
                        tint = colors.textPrimary,
                        modifier = Modifier.testTag("unified_chat_drawer_button")
                    ) {
                        AsymmetricDrawerIcon(
                            color = colors.textPrimary,
                            modifier = Modifier.size(22.dp)
                        )
                    }

                    val topBarTitle = remember(
                        uiState.isVideoContext,
                        uiState.activeConversationTitle,
                        uiState.videoSnapshot?.clip?.title
                    ) {
                        when {
                            !uiState.isVideoContext -> uiState.activeConversationTitle.ifBlank { "对话" }
                            uiState.activeConversationTitle.isNotBlank() -> uiState.activeConversationTitle
                            else -> uiState.videoSnapshot?.clip?.title?.ifBlank { "视频对话" } ?: "视频对话"
                        }
                    }
                    Text(
                        text = topBarTitle,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.textPrimary,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("unified_chat_top_title")
                    )

                    BiliTouchIconButton(
                        onClick = { controller.startNewConversationInCurrentContext() },
                        contentDescription = "新建对话",
                        tint = colors.textPrimary,
                        modifier = Modifier.testTag("unified_chat_new_button")
                    ) {
                        NewChatComposeIcon(
                            color = colors.textPrimary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }

                // Associated video context bar (fullscreen only; hidden in half-screen/multi-window)
                if (uiState.isVideoContext && !isHalfScreen) {
                    UnifiedVideoContextBar(
                        videoTitle = uiState.videoSnapshot?.clip?.title?.ifBlank { uiState.videoInput }.orEmpty(),
                        loading = uiState.loadingVideo,
                        loadError = uiState.videoLoadError,
                        canOpenDetails = !uiState.loadingVideo &&
                            uiState.videoLoadError.isNullOrBlank() &&
                            (uiState.videoSnapshot != null || uiState.videoInput.isNotBlank()),
                        onOpenDetails = {
                            val resolvedInput = uiState.videoSnapshot?.clip?.url
                                ?.takeIf { it.isNotBlank() }
                                ?: uiState.videoInput.ifBlank { uiState.videoSnapshot?.clip?.bvid.orEmpty() }
                            val resolvedClipKey = uiState.videoSnapshot?.clipKey
                                ?.takeIf { it.isNotBlank() }
                                ?: uiState.contextKey.takeIf { it != GENERAL_CHAT_CONTEXT_KEY }.orEmpty()
                            if (resolvedInput.isNotBlank() || resolvedClipKey.isNotBlank()) {
                                onOpenVideoDetails(resolvedInput, resolvedClipKey, "subtitles")
                            }
                        },
                        onRetry = controller::retryLoadVideo,
                        onExitVideoContext = controller::startNewGeneralConversation
                    )
                }

                val snapshot = uiState.videoSnapshot
                val density = LocalDensity.current
                val effectiveImeVisible = imeVisibleOverride ?: (WindowInsets.ime.getBottom(density) > 0)
                val bottomOverlayPadding = if (effectiveImeVisible) 0.dp else LocalBottomOverlayPadding.current
                ChatPanel(
                    input = ChatPanelInput(
                        messages = uiState.messages,
                        activeConversationTitle = uiState.activeConversationTitle,
                        videoTitle = snapshot?.clip?.title.orEmpty(),
                        activeChatTask = uiState.activeChatTask,
                        chatStream = controller.chatStream,
                        draft = uiState.currentDraft,
                        onDraftChange = controller::updateDraft,
                        slashSkills = uiState.settings.slashSkills,
                        modelChoices = uiState.aiModelChoices,
                        defaultProviderId = uiState.settings.defaultModel,
                        defaultModel = uiState.settings.defaultAiModel,
                        defaultThinkingLevel = uiState.settings.aiThinkingLevel,
                        chatThinkingLevel = uiState.settings.chatThinkingLevel,
                        onThinkingLevelChange = controller::selectThinkingLevel,
                        errorMessage = uiState.errorMessage,
                        costGuardMessage = uiState.costGuardMessage,
                        onSendMessage = { controller.sendMessage() },
                        onSendQuickPrompt = { prompt -> controller.sendMessage(quickPromptOverride = prompt) },
                        onEditAndResend = controller::editAndResendMessage,
                        onRegenerate = controller::regenerateMessage,
                        onSaveToNotes = controller::saveMessageToNotes,
                        onConfirmCostGuard = controller::confirmCostGuard,
                        onDismissCostGuard = controller::dismissCostGuard,
                        onCancelTask = controller::cancelTask,
                        onOpenConversationHistory = {
                            keyboard?.hide()
                            scope.launch { drawerState.open() }
                        },
                        onNewConversation = controller::startNewConversationInCurrentContext,
                        onJumpToTime = { seconds ->
                            val rawClip = snapshot?.clip?.rawClipJson
                            if (rawClip != null) {
                                onJumpToBilibili(rawClip, seconds)
                            }
                        },
                        isVideoContext = uiState.isVideoContext,
                        showHeader = false,
                        autoFocusInput = false,
                        imeVisibleOverride = imeVisibleOverride
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(bottom = bottomOverlayPadding)
                        .imePadding()
                )
                }
            }
        }
    }
}

@Composable
private fun AsymmetricDrawerIcon(
    color: Color,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val strokeWidth = 2.dp.toPx()
        val insetX = 2.dp.toPx()
        val topY = size.height * 0.36f
        val bottomY = size.height * 0.64f
        drawLine(
            color = color,
            start = Offset(insetX, topY),
            end = Offset(size.width - insetX, topY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
        drawLine(
            color = color,
            start = Offset(insetX, bottomY),
            end = Offset(insetX + (size.width - insetX * 2f) * 0.62f, bottomY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
    }
}

@Composable
private fun NewChatComposeIcon(
    color: Color,
    modifier: Modifier = Modifier
) {
    Canvas(modifier = modifier) {
        val strokeWidth = 1.85.dp.toPx()
        val w = size.width
        val h = size.height
        val left = w * 0.14f
        val top = h * 0.20f
        val right = w * 0.80f
        val bottom = h * 0.86f
        val r = w * 0.16f
        // Open top-right rounded square frame
        val framePath = Path().apply {
            moveTo(w * 0.56f, top)
            lineTo(left + r, top)
            quadraticTo(left, top, left, top + r)
            lineTo(left, bottom - r)
            quadraticTo(left, bottom, left + r, bottom)
            lineTo(right - r, bottom)
            quadraticTo(right, bottom, right, bottom - r)
            lineTo(right, h * 0.44f)
        }
        drawPath(
            path = framePath,
            color = color,
            style = Stroke(
                width = strokeWidth,
                cap = StrokeCap.Round,
                join = StrokeJoin.Round
            )
        )
        // Diagonal pen stroke pointing into the top-right opening
        drawLine(
            color = color,
            start = Offset(w * 0.46f, h * 0.54f),
            end = Offset(w * 0.86f, h * 0.14f),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round
        )
    }
}

@Composable
private fun UnifiedVideoContextBar(
    videoTitle: String,
    loading: Boolean,
    loadError: String?,
    canOpenDetails: Boolean,
    onOpenDetails: () -> Unit,
    onRetry: () -> Unit,
    onExitVideoContext: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val radius = 16.dp
    val surfaceColor = if (colors.isEditorial) {
        colors.card
    } else {
        colors.card.copy(alpha = if (colors.isDark) 0.88f else 0.92f)
    }
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
        shape = RoundedCornerShape(radius),
        color = surfaceColor,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 40.dp)
                .clickable(enabled = canOpenDetails, role = Role.Button, onClick = onOpenDetails)
                .padding(start = BiliScriptSpacing.item, end = BiliScriptSpacing.detail)
                .testTag("unified_chat_video_bar"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            when {
                loading -> {
                    CircularProgressIndicator(
                        modifier = Modifier.size(15.dp),
                        strokeWidth = 2.dp,
                        color = colors.accent
                    )
                    Text(
                        text = "正在加载视频...",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                }
                !loadError.isNullOrBlank() -> {
                    Text(
                        text = loadError,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = 40.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(role = Role.Button, onClick = onRetry)
                            .padding(horizontal = BiliScriptSpacing.related)
                            .testTag("unified_chat_video_retry_button")
                    ) {
                        Text(
                            text = "重试",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.tintedAccentText
                        )
                    }
                }
                else -> {
                    Text(
                        text = videoTitle.ifBlank { "当前视频" },
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(28.dp)
                            .testTag("unified_chat_video_details_entry")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.NorthEast,
                            contentDescription = "打开视频详情",
                            tint = colors.tintedAccentText,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
            BiliTouchIconButton(
                onClick = onExitVideoContext,
                contentDescription = "返回通用对话",
                tint = colors.textFaint,
                modifier = Modifier.testTag("unified_chat_video_close_button")
            ) {
                Icon(
                    imageVector = Icons.Outlined.Close,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp)
                )
            }
        }
    }
}

@Composable
private fun UnifiedConversationDrawerRow(
    item: ConversationSummaryModel,
    selected: Boolean,
    onSelect: () -> Unit,
    onDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val updatedLabel = remember(item.updatedAtMs) { formatUnifiedConversationTime(item.updatedAtMs) }
    val isVideo = item.isVideoContext && item.contextKey != GENERAL_CHAT_CONTEXT_KEY

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(14.dp))
                .background(if (selected) colors.accentSoft else Color.Transparent)
                .clickable(role = Role.Button, onClick = onSelect)
                .padding(
                    start = BiliScriptSpacing.item,
                    end = BiliScriptSpacing.detail,
                    top = BiliScriptSpacing.related,
                    bottom = BiliScriptSpacing.related
                )
                .testTag("unified_chat_item_${item.id}"),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                Text(
                    text = item.title.ifBlank { "未命名对话" },
                    style = MaterialTheme.typography.titleSmall.copy(
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                    ),
                    color = if (selected) colors.tintedAccentText else colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (isVideo && item.contextTitle.isNotBlank()) {
                    Text(
                        text = item.contextTitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                val meta = buildList {
                    add("${item.messageCount} 条消息")
                    if (updatedLabel.isNotBlank()) add(updatedLabel)
                }.joinToString(" · ")
                Text(
                    text = meta,
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            BiliTouchIconButton(
                onClick = onDelete,
                contentDescription = "删除对话：${item.title.ifBlank { item.id }}",
                tint = colors.textFaint,
                modifier = Modifier.testTag("unified_chat_delete_${item.id}")
            ) {
                Icon(
                    imageVector = Icons.Outlined.DeleteOutline,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
        if (!selected) {
            HorizontalDivider(
                color = colors.divider,
                thickness = 0.5.dp,
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.item)
            )
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

private fun formatUnifiedConversationTime(epochMs: Long): String {
    if (epochMs <= 0L) return ""
    return runCatching {
        SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(epochMs))
    }.getOrDefault("")
}
