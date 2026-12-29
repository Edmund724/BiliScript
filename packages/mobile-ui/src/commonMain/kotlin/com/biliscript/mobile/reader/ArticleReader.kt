package com.biliscript.mobile.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton

@Composable
internal fun ArticleReader(
    article: MobileArticle,
    onSummarize: () -> Unit,
    onAsk: () -> Unit,
    modifier: Modifier = Modifier,
    coverBitmap: @Composable (String) -> ImageBitmap? = { null }
) = key(article.url) {
    val colors = BiliScriptTheme.colors
    val uri = LocalUriHandler.current
    var failedUrl by remember { mutableStateOf<String?>(null) }
    fun open(url: String) {
        failedUrl = runCatching { uri.openUri(url) }.exceptionOrNull()?.let { url }
    }
    val paragraphs = remember(article.text) { article.text.lines().filter(String::isNotBlank) }
    Column(
        modifier.fillMaxSize().padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            item {
                Text(article.title, style = BiliScriptTheme.typography.strongTitle, color = colors.textPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                    Text(
                        article.author,
                        Modifier.weight(1f).padding(vertical = BiliScriptSpacing.detail),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                    Text(
                        "查看原文",
                        Modifier.sizeIn(minHeight = BiliScriptTouchMin)
                            .clickable(role = Role.Button) { open(article.url) }
                            .padding(vertical = BiliScriptSpacing.detail),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.accent
                    )
                }
            }
            items(paragraphs) { paragraph ->
                SelectionContainer {
                    Text(paragraph, style = MaterialTheme.typography.bodyLarge, color = colors.textPrimary)
                }
            }
            itemsIndexed(article.images) { index, url ->
                val bitmap = coverBitmap(url)
                val label = "查看原图 ${index + 1}"
                val link = Modifier.fillMaxWidth().sizeIn(minHeight = BiliScriptTouchMin)
                    .clickable(role = Role.Button, onClickLabel = label) { open(url) }
                if (bitmap == null) {
                    Text(label, link.padding(vertical = BiliScriptSpacing.detail), color = colors.accent)
                } else {
                    Image(bitmap, label, link)
                }
            }
            if (article.comments.isNotEmpty() || article.commentsError != null) {
                item {
                    Text(
                        "评论",
                        Modifier.padding(top = BiliScriptSpacing.item),
                        style = BiliScriptTheme.typography.strongTitle,
                        color = colors.textPrimary
                    )
                }
                items(article.comments) {
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                }
                article.commentsError?.let { item { Text("未能读取评论，请查看原文。", color = colors.textSecondary) } }
            }
        }
        failedUrl?.let { url ->
            SelectionContainer { Text("无法打开链接，请复制到浏览器查看。\n$url", color = colors.textSecondary) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
            BiliPrimaryButton("准备总结", onSummarize, Modifier.weight(1f))
            BiliSecondaryButton("提问", onAsk, Modifier.weight(1f))
        }
    }
}
