package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

internal class ConversationMatches<T>(
    val items: List<T>,
    val loading: Boolean,
    val failed: Boolean = false
)

@Composable
internal fun <T> rememberConversationSearch(
    source: Any,
    revision: Any,
    query: String,
    videoKey: String?,
    read: suspend CoroutineScope.(keyword: String, videoKey: String?) -> List<T>?
): ConversationMatches<T> {
    val keyword = query.trim()
    val result = remember(source, revision, keyword, videoKey) {
        mutableStateOf(ConversationMatches<T>(emptyList(), loading = true))
    }
    LaunchedEffect(result) {
        if (keyword.isNotEmpty()) delay(200)
        val rows = try {
            read(keyword, videoKey)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        ensureActive()
        result.value = ConversationMatches(rows.orEmpty(), loading = false, failed = rows == null)
    }
    return result.value
}

@Composable
internal fun ConversationSearchField(
    query: String,
    onQueryChange: (String) -> Unit,
    tag: String,
    placeholder: String = "搜索标题、链接或消息正文"
) {
    val colors = BiliScriptTheme.colors
    BiliInputField(
        value = query,
        onValueChange = onQueryChange,
        placeholder = placeholder,
        inputTestTag = tag,
        leading = {
            Icon(
                imageVector = ReaderIcons.search,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(19.dp)
            )
        },
        trailing = if (query.isNotEmpty()) {
            {
                BiliTouchIconButton(
                    onClick = { onQueryChange("") },
                    contentDescription = "清空搜索",
                    tint = colors.textSecondary,
                    modifier = Modifier.testTag("${tag}_clear")
                ) {
                    Icon(
                        imageVector = ReaderIcons.close,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        } else null
    )
}

@Composable
internal fun ConversationExcerpt(text: String) {
    if (text.isBlank()) return
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = BiliScriptTheme.colors.textSecondary,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis
    )
}
