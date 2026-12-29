package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.reader.ArticleReader
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.widgets.AnkiAction

private const val SUMMARY_QUESTION = "请总结这篇图文的主要内容，区分作者观点和评论区的看法。"

@Composable
internal fun AppleArticle(
    article: MobileArticle,
    conversations: () -> GeneralConversations,
    onBack: () -> Unit,
    onModels: () -> Unit,
    sendAnki: suspend (ReaderFile, AnkiAction) -> Unit,
    backHandler: @Composable (() -> Unit) -> Unit,
    coverBitmap: @Composable (String) -> ImageBitmap?
) = key(article.url) {
    val state = rememberSaveableStateHolder()
    var chat by remember { mutableStateOf<GeneralConversations?>(null) }
    fun open(summarize: Boolean) {
        val chats = conversations()
        val current = chats.current
        if (current.turns.isEmpty() && current.input.attachments.isEmpty()) {
            current.input = current.input.copy(attachments = listOf(article.attachment))
        }
        if (current.draft.isBlank() || current.draft == SUMMARY_QUESTION) {
            current.draft = if (summarize) SUMMARY_QUESTION else ""
        }
        chat = chats
    }
    fun back() {
        if (chat == null) onBack() else chat = null
    }
    backHandler(::back)
    val active = chat
    BiliSubpageScaffold(
        title = if (active == null) "图文" else article.title,
        isScrolled = false,
        onBack = ::back,
        backButtonTestTag = "article-back"
    ) { top ->
        Box(Modifier.fillMaxSize().padding(top = top)) {
            if (active == null) {
                state.SaveableStateProvider("body") {
                    ArticleReader(
                        article, onSummarize = { open(true) }, onAsk = { open(false) },
                        coverBitmap = coverBitmap
                    )
                }
            } else {
                active.ChatPanel(onModels, sendAnki)
            }
        }
    }
}
