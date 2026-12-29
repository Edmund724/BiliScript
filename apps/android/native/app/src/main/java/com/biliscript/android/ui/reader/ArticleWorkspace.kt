package com.biliscript.android.ui.reader

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatDrafts
import com.biliscript.android.ui.chat.GeneralChatPanel
import com.biliscript.android.ui.chat.UnifiedChatController
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.android.ui.navigation.LocalBottomOverlayPadding
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.reader.ArticleReader
import com.biliscript.mobile.theme.BiliSubpageScaffold

@Composable
internal fun ArticleWorkspace(
    article: MobileArticle,
    drafts: ChatDrafts,
    store: ReaderStore,
    onOpenSettings: (String) -> Unit,
    onExit: () -> Unit,
    modifier: Modifier = Modifier
) {
    val scope = rememberCoroutineScope()
    val requestPermission = LocalRequestNotificationPermission.current
    val controller = remember(store, drafts, article) {
        UnifiedChatController(store, scope, drafts, onRequestNotificationPermission = requestPermission)
    }
    DisposableEffect(controller) {
        onDispose { controller.close() }
    }
    val pages = rememberSaveableStateHolder()

    fun openChat(summarize: Boolean) {
        val state = controller.state.value
        val draft = state.currentDraft
        val first = state.isNewConversation && draft.attachments.none { it.id == article.attachment.id }
        val text = if (summarize && draft.text.isBlank()) {
            "请总结这篇图文的主要内容，区分作者观点和评论区意见。"
        } else draft.text
        controller.updateDraft(draft.copy(
            text = text,
            attachments = if (first) listOf(article.attachment) + draft.attachments else draft.attachments
        ))
        drafts.articleChatOpen = true
    }

    fun back() {
        if (drafts.articleChatOpen) drafts.articleChatOpen = false else onExit()
    }

    BackHandler(onBack = ::back)
    BiliSubpageScaffold(
        title = if (drafts.articleChatOpen) article.title else if (article.kind == "column") "专栏" else "动态",
        isScrolled = false,
        onBack = ::back,
        modifier = modifier
    ) { top ->
        val content = Modifier.padding(top = top, bottom = LocalBottomOverlayPadding.current).imePadding()
        if (drafts.articleChatOpen) {
            val state by controller.state.collectAsState()
            GeneralChatPanel(
                controller, store, state, onOpenSettings, content,
                onNewConversation = {
                    controller.startNewGeneralConversation()
                    openChat(summarize = false)
                }
            )
        } else {
            pages.SaveableStateProvider(article.url) {
                ArticleReader(
                    article,
                    onSummarize = { openChat(summarize = true) },
                    onAsk = { openChat(summarize = false) },
                    modifier = content,
                    coverBitmap = { rememberBiliCoverBitmap(it, article = true) }
                )
            }
        }
    }
}
