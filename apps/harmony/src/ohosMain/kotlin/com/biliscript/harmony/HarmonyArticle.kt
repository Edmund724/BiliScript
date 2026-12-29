@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.backhandler.BackHandler
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asComposeImageBitmap
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.reader.ArticleReader
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSubpageScaffold
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.jetbrains.skia.Codec
import org.jetbrains.skia.Data
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.impl.use

@Composable
internal fun HarmonyArticle(
    article: MobileArticle,
    chat: HarmonyChat?,
    back: () -> Unit,
    onChat: () -> Unit
) = key(article.url) {
    val scope = rememberCoroutineScope()
    var opening by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun compose(question: String) {
        if (opening) return
        if (chat == null) {
            error = "当前样本未启用对话，请返回正式首页打开图文。"
            return
        }
        opening = true
        scope.launch {
            val previous = chat.general.value
            chat.openArticle(article, question).join()
            if (chat.general.value === previous) {
                error = chat.historyError.value ?: "无法准备图文对话，请重试。"
                opening = false
                return@launch
            }
            onChat()
            back()
        }
    }
    BackHandler(true, back)
    BiliSubpageScaffold(
        title = if (article.kind == "column") "专栏" else "动态",
        isScrolled = false,
        onBack = back
    ) { top ->
        Column(Modifier.fillMaxSize().padding(top = top).navigationBarsPadding()) {
            error?.let { BiliStatusDot(it, tone = BiliStatusTone.WARN) }
            ArticleReader(
                article,
                onSummarize = { compose("请总结这篇图文的主要内容，区分作者观点和评论区意见。") },
                onAsk = { compose("") },
                coverBitmap = { rememberArticleImage(it) }
            )
        }
    }
}

private val picturePath = Regex(
    """https://i[012]\.hdslb\.com/bfs/(?:new_dyn|article|album)/(?:[a-z0-9_-]{1,64}/)?[a-z0-9_-]{1,128}\.(?:jpe?g|png|webp)""",
    RegexOption.IGNORE_CASE
)
private val downloads = Semaphore(3)

@Composable
private fun rememberArticleImage(url: String): ImageBitmap? = key(url) {
    produceState<ImageBitmap?>(null) {
        val path = url.substringBefore('?').substringBefore('#').substringBefore('@')
        if (!picturePath.matches(path)) return@produceState
        value = try {
            downloads.withPermit { downloadPicture("$path@640w_640h_0c.webp") }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }.value
}

private suspend fun downloadPicture(url: String): ImageBitmap? = withContext(Dispatchers.Default) {
    val call = RcpCall()
    val bytes = try {
        call.start(this, url, "GET", mapOf("Referer" to "https://www.bilibili.com/"), null, 10_000u)
        val response = call.head.await()
        if (response.status != 200 || response.type?.substringBefore(';') != "image/webp") return@withContext null
        call.readSessionBody()
    } finally {
        call.cancel()
    }
    Data.makeFromBytes(bytes).use { data ->
        Codec.makeFromData(data).use { codec ->
            if (codec.encodedImageFormat != EncodedImageFormat.WEBP || codec.frameCount != 1 ||
                codec.width !in 1..640 || codec.height !in 1..640) return@withContext null
            codec.readPixels().setImmutable().asComposeImageBitmap()
        }
    }
}
