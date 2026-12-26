package com.biliscript.android.ui.chat

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.settings.SettingsSection
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedTransparencyEnabled
import com.biliscript.android.ui.theme.safeTopPadding
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.launch
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

@Composable
internal fun UnifiedChatTab(
    controller: UnifiedChatController,
    store: ReaderStore,
    onOpenSettings: (String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    imeVisibleOverride: Boolean? = null
) {
    val colors = BiliScriptTheme.colors
    val bottomOverlayPadding = LocalBottomOverlayPadding.current
    val keyboard = LocalSoftwareKeyboardController.current
    val uiState by controller.state.collectAsState()
    val workspace by controller.videoWorkspace.collectAsState()
    val session = workspace?.state?.collectAsState()?.value?.session

    var drawerOpen by rememberSaveable { mutableStateOf(false) }
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val blurBackground = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        !colors.isEditorial &&
        !rememberBiliHighContrastEnabled() &&
        !rememberBiliReducedTransparencyEnabled() &&
        !reducedMotion
    var wasDrawerOpen by remember { mutableStateOf(false) }
    val latestSearchQuery by rememberUpdatedState(uiState.conversationSearchQuery)

    LaunchedEffect(drawerOpen) {
        if (drawerOpen) {
            wasDrawerOpen = true
            keyboard?.hide()
            controller.refreshAllConversations()
        } else if (wasDrawerOpen) {
            wasDrawerOpen = false
            keyboard?.hide()
            if (latestSearchQuery.isNotEmpty()) controller.updateConversationSearchQuery("")
        }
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

    ChatHistoryDrawer(
        open = drawerOpen,
        onSettled = { drawerOpen = it },
        reducedMotion = reducedMotion,
        blurBackground = blurBackground,
        modifier = modifier,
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
                Column(modifier = Modifier.fillMaxSize()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .safeTopPadding()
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
                                    painter = painterResource(R.drawable.ms_search),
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
                                            painter = painterResource(R.drawable.ms_close),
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

                    BiliLazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .testTag("unified_chat_drawer_list"),
                        contentPadding = PaddingValues(
                            start = BiliScriptTheme.pageGutter,
                            top = BiliScriptTheme.pageGutter,
                            end = BiliScriptTheme.pageGutter,
                            bottom = BiliScriptTheme.pageGutter + bottomOverlayPadding
                        ),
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
                                val isSelected = item.id == (session?.conversationId ?: uiState.activeConversationId) &&
                                    itemContextKey == (session?.clipKey ?: GENERAL_CHAT_CONTEXT_KEY)
                                UnifiedConversationDrawerRow(
                                    item = item,
                                    selected = isSelected,
                                    onSelect = {
                                        keyboard?.hide()
                                        close()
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
    ) { open ->
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag("unified_chat_screen"),
            color = colors.canvas
        ) {
            val openHistory: () -> Unit = {
                keyboard?.hide()
                open()
            }
            if (session != null) {
                ReaderWorkspaceScreen(
                    route = session.toRoute(),
                    store = store,
                    controller = workspace,
                    onExitVideo = controller::startNewGeneralConversation,
                    onOpenSettings = onOpenSettings,
                    onOpenAuthLogin = onOpenAuthLogin,
                    onOpenConversationHistoryExternal = openHistory,
                    imeVisibleOverride = imeVisibleOverride
                )
            } else {
                val autoRead = remember { AutoReadControl() }
                Column(modifier = Modifier.fillMaxSize()) {
                    UnifiedChatTopBar(
                        onOpenHistory = openHistory,
                        onNewConversation = controller::startNewGeneralConversation,
                        autoRead = autoRead,
                        modifier = Modifier.safeTopPadding()
                    ) {
                        val topBarTitle = uiState.activeConversationTitle.ifBlank { "对话" }
                        Text(
                            text = topBarTitle,
                            style = BiliScriptTheme.typography.strongTitle,
                            color = colors.textPrimary,
                            textAlign = TextAlign.Center,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = BiliScriptTouchMin + BiliScriptSpacing.detail)
                                .testTag("unified_chat_top_title")
                        )
                    }

                    val modelPicker = rememberChatModelPicker(store, uiState.aiModelChoices, uiState.settings)
                    val conversationId = uiState.activeConversationId
                    ChatPanel(
                        compactionTarget = ChatCompactionTarget(store.host, GENERAL_CHAT_CONTEXT_KEY, conversationId),
                        dictationTarget = DictationTarget(store.host, conversationId) {
                            controller.state.value.takeIf {
                                controller.videoWorkspace.value == null && it.activeConversationId == conversationId
                            }?.currentDraft
                        },
                        input = ChatPanelInput(
                            attachmentLoader = rememberTextAttachmentLoader(store, uiState.settings.options.textAttachments),
                            sendOnEnter = uiState.settings.chatSendOnEnter,
                            followUps = controller.followUpActions(),
                            messages = uiState.messages,
                            onConfigureAi = if (modelPicker.active != null) null else {
                                { onOpenSettings(SettingsSection.AI_PROVIDERS.wireKey) }
                            },
                            conversationReady = uiState.conversationReady,
                            activeChatTask = uiState.activeChatTask,
                            chatStream = controller.chatStream,
                            completedReplies = controller.completedReplies,
                            draft = uiState.currentDraft,
                            onDraftChange = controller::updateDraft,
                            modelPicker = modelPicker,
                            onModelSelect = controller::selectChatModel,
                            onThinkingLevelChange = controller::selectThinkingLevel,
                            errorMessage = uiState.errorMessage,
                            costGuardMessage = uiState.costGuardMessage,
                            onSendMessage = { controller.sendMessage() },
                            onEditAndResend = controller::editAndResendMessage,
                            onRegenerate = controller::regenerateMessage,
                            onConfirmCostGuard = controller::confirmCostGuard,
                            onDismissCostGuard = controller::dismissCostGuard,
                            onCancelTask = controller::cancelTask,
                            onNewConversation = controller::startNewGeneralConversation,
                            isVideoContext = false,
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
                autoRead.Feedback()
            }
        }
    }
}

@Composable
private fun ChatHistoryDrawer(
    open: Boolean,
    onSettled: (Boolean) -> Unit,
    reducedMotion: Boolean,
    blurBackground: Boolean,
    modifier: Modifier,
    drawerContent: @Composable (close: () -> Unit) -> Unit,
    content: @Composable (open: () -> Unit) -> Unit
) {
    val scope = rememberCoroutineScope()
    val colors = BiliScriptTheme.colors
    val scrim = if (blurBackground) colors.scrim.copy(alpha = colors.scrim.alpha * 0.45f) else colors.scrim
    val flingThreshold = with(LocalDensity.current) { 400.dp.toPx() }
    val haptic = LocalHapticFeedback.current
    var widthPx by remember { mutableIntStateOf(0) }
    var progress by remember { mutableFloatStateOf(if (open) 1f else 0f) }
    var settling by remember { mutableStateOf(false) }
    val dragState = rememberDraggableState { delta ->
        progress = (progress + delta / widthPx).coerceIn(0f, 1f)
    }

    fun settle(expand: Boolean, velocity: Float, fromDrag: Boolean) {
        scope.launch {
            // 和拖动共用互斥锁，按下时由手势接管当前帧的位置。
            dragState.drag {
                val target = if (expand) 1f else 0f
                if (!reducedMotion && progress != target && widthPx > 0) {
                    settling = true
                    try {
                        AnimationState(progress, velocity / widthPx).animateTo(
                            targetValue = target,
                            animationSpec = spring(
                                dampingRatio = Spring.DampingRatioNoBouncy,
                                stiffness = 500f,
                                visibilityThreshold = 0.5f / widthPx
                            )
                        ) {
                            progress = value.coerceIn(0f, 1f)
                            if (progress == target) cancelAnimation()
                        }
                    } finally {
                        settling = false
                    }
                }
                progress = target
                if (fromDrag && expand != open) haptic.performHapticFeedback(HapticFeedbackType.GestureEnd)
                onSettled(expand)
            }
        }
    }

    val close = { settle(false, 0f, fromDrag = false) }
    BackHandler(enabled = open, onBack = close)
    Box(
        modifier.fillMaxSize().draggable(
            state = dragState,
            orientation = Orientation.Horizontal,
            enabled = widthPx > 0,
            reverseDirection = LocalLayoutDirection.current == LayoutDirection.Rtl,
            startDragImmediately = settling,
            onDragStopped = { velocity ->
                val expand = if (abs(velocity) >= flingThreshold) velocity > 0f else progress >= 0.5f
                settle(expand, velocity, fromDrag = true)
            }
        )
    ) {
        val backdrop = if (blurBackground) {
            Modifier.graphicsLayer {
                val radius = 14.dp.toPx() * progress
                renderEffect = if (radius > 0f) BlurEffect(radius, radius, TileMode.Clamp) else null
            }
        } else Modifier
        Box(backdrop.semantics { if (open) hideFromAccessibility() }) {
            content { settle(true, 0f, fromDrag = false) }
        }
        val dismissScrim = if (open) {
            Modifier.clickable(
                interactionSource = null,
                indication = null,
                onClickLabel = "关闭全部对话",
                onClick = close
            )
        } else Modifier
        Canvas(Modifier.matchParentSize().then(dismissScrim)) {
            drawRect(scrim, alpha = progress)
        }
        Box(
            Modifier
                .onSizeChanged { widthPx = it.width }
                .offset { IntOffset(((progress - 1f) * widthPx).roundToInt(), 0) }
                .semantics {
                    if (open) {
                        paneTitle = "全部对话"
                        dismiss { close(); true }
                    } else {
                        hideFromAccessibility()
                    }
                }
        ) {
            drawerContent(close)
        }
    }
}

@Composable
internal fun UnifiedChatTopBar(
    onOpenHistory: () -> Unit,
    onNewConversation: () -> Unit,
    autoRead: AutoReadControl,
    modifier: Modifier = Modifier,
    center: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        BiliTouchIconButton(
            onClick = onOpenHistory,
            contentDescription = "全部对话",
            tint = colors.textPrimary,
            modifier = Modifier.testTag("unified_chat_drawer_button")
        ) {
            AsymmetricDrawerIcon(
                color = colors.textPrimary,
                modifier = Modifier.size(22.dp)
            )
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { center() }
        autoRead.Button()
        BiliTouchIconButton(
            onClick = onNewConversation,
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
                    style = BiliScriptTheme.typography.historyTitle(selected),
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
                    painter = painterResource(R.drawable.ms_delete),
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
