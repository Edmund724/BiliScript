package com.biliscript.android.ui.chat

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.rememberBiliHighContrastEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedMotionEnabled
import com.biliscript.android.ui.theme.rememberBiliReducedTransparencyEnabled
import com.biliscript.mobile.chat.ChatHistoryDrawer
import com.biliscript.mobile.chat.ConversationList
import com.biliscript.mobile.chat.ConversationRow
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.safeTopPadding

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
    val videoKey = session?.clipKey?.takeIf { it.isNotBlank() }
    var currentVideoOnly by rememberSaveable(videoKey) { mutableStateOf(false) }

    LaunchedEffect(drawerOpen) {
        if (drawerOpen) {
            wasDrawerOpen = true
            keyboard?.hide()
            controller.refreshAllConversations()
        } else if (wasDrawerOpen) {
            wasDrawerOpen = false
            currentVideoOnly = false
            keyboard?.hide()
            if (latestSearchQuery.isNotEmpty()) controller.updateConversationSearchQuery("")
        }
    }

    val results = rememberConversationResults(
        store = store,
        conversations = uiState.allConversations,
        loading = uiState.conversationsLoading,
        clipKey = if (currentVideoOnly) videoKey else null,
        query = if (drawerOpen) uiState.conversationSearchQuery else ""
    )

    ChatHistoryDrawer(
        open = drawerOpen,
        onSettled = { drawerOpen = it },
        reducedMotion = reducedMotion,
        blurBackground = blurBackground,
        modifier = modifier,
        handleBack = { enabled, close -> BackHandler(enabled = enabled, onBack = close) },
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
                ConversationList(
                    entries = results.items,
                    key = { "${it.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }}:${it.id}" },
                    query = uiState.conversationSearchQuery,
                    onQueryChange = controller::updateConversationSearchQuery,
                    emptyMessage = results.emptyMessage,
                    loading = results.loading,
                    currentVideoOnly = currentVideoOnly,
                    onFilter = if (videoKey == null) null else ({ currentVideoOnly = it }),
                    onNewConversation = if (session == null) null else ({
                        close()
                        controller.startNewGeneralConversation()
                    })
                ) { item ->
                    val contextKey = item.contextKey.ifBlank { GENERAL_CHAT_CONTEXT_KEY }
                    ConversationRow(
                        item = remember(item) { item.entry() },
                        selected = item.id == (session?.conversationId ?: uiState.activeConversationId) &&
                            contextKey == (session?.clipKey ?: GENERAL_CHAT_CONTEXT_KEY),
                        onSelect = {
                            keyboard?.hide()
                            close()
                            controller.openConversation(item)
                        }
                    ) {
                        BiliTouchIconButton(
                            onClick = { controller.deleteConversation(item) },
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
        ConversationHistoryButton(onOpenHistory)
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
internal fun ConversationHistoryButton(onOpenHistory: () -> Unit) {
    BiliTouchIconButton(
        onClick = onOpenHistory,
        contentDescription = "全部对话",
        modifier = Modifier.testTag("unified_chat_drawer_button")
    ) {
        AsymmetricDrawerIcon(
            color = BiliScriptTheme.colors.textPrimary,
            modifier = Modifier.size(22.dp)
        )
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
