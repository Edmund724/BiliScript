package com.biliscript.mobile.chat

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons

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
