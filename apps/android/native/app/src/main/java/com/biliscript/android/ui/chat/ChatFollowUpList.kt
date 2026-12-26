package com.biliscript.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton

@Composable
internal fun ChatFollowUpList(actions: ChatFollowUpActions) {
    val items = actions.queue.items
    if (items.isEmpty()) return
    val colors = BiliScriptTheme.colors
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = BiliScriptTheme.pageGutter)
            .background(colors.surface2, RoundedCornerShape(BiliScriptRadius.md))
            .heightIn(max = 160.dp)
            .verticalScroll(rememberScrollState())
            .testTag("chat_follow_ups")
    ) {
        if (items.any { it.paused }) {
            TextButton(onClick = actions::resume, modifier = Modifier.align(Alignment.End)) {
                Text("继续发送", color = colors.accent)
            }
        }
        items.forEach { item ->
            key(item.id) { FollowUpRow(item, actions) }
        }
    }
}

@Composable
private fun FollowUpRow(item: ChatFollowUp, actions: ChatFollowUpActions) {
    val colors = BiliScriptTheme.colors
    val draft = item.draft
    val edit = item.editing
    val textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary)
    Row(
        Modifier.fillMaxWidth().padding(start = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            painterResource(if (item.steer) R.drawable.ms_arrow_upward else R.drawable.ms_schedule),
            contentDescription = if (item.paused) "已暂停" else if (item.steer) "立即发送" else "排队",
            tint = if (item.paused) colors.textFaint else colors.textSecondary,
            modifier = Modifier.size(16.dp)
        )
        Column(Modifier.weight(1f).padding(horizontal = BiliScriptSpacing.related)) {
            if (edit != null) {
                BasicTextField(
                    state = edit,
                    textStyle = textStyle,
                    cursorBrush = SolidColor(colors.accent),
                    lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 3),
                    modifier = Modifier.fillMaxWidth().testTag("chat_follow_up_edit")
                )
            } else if (draft.text.isNotBlank()) {
                Text(draft.text, style = textStyle, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            val media = buildList {
                draft.quote?.let { add("引用 · ${it.text}") }
                if (draft.images.isNotEmpty()) add("${draft.images.size} 张图片")
                draft.attachments.forEach { add(it.name) }
            }
            if (media.isNotEmpty()) {
                Text(
                    media.joinToString(" · "), style = MaterialTheme.typography.labelSmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, color = colors.textSecondary
                )
            }
        }
        if (edit != null) {
            fun editedDraft() = draft.copy(text = edit.text.toString())
            BiliTouchIconButton(
                onClick = {
                    val next = editedDraft()
                    if (next.hasPayload) actions.update(item, item.copy(draft = next, editing = null))
                },
                contentDescription = "保存修改", enabled = editedDraft().hasPayload, tint = colors.accent
            ) { Icon(painterResource(R.drawable.ms_check), null, Modifier.size(18.dp)) }
            BiliTouchIconButton(
                onClick = { actions.update(item, item.copy(editing = null)) },
                contentDescription = "取消修改", tint = colors.textSecondary
            ) { Icon(painterResource(R.drawable.ms_close), null, Modifier.size(18.dp)) }
        } else {
            if (!item.steer || item.paused) {
                BiliTouchIconButton(
                    onClick = { actions.update(item, item.copy(steer = true, paused = false)) },
                    contentDescription = "改为立即发送", tint = colors.accent
                ) { Icon(painterResource(R.drawable.ms_arrow_upward), null, Modifier.size(18.dp)) }
            }
            BiliTouchIconButton(
                onClick = { actions.update(item, item.startEditing()) },
                contentDescription = "编辑待发消息", tint = colors.textSecondary
            ) { Icon(painterResource(R.drawable.ms_edit), null, Modifier.size(18.dp)) }
            BiliTouchIconButton(
                onClick = { actions.update(item, null) },
                contentDescription = "删除待发消息", tint = colors.textSecondary
            ) { Icon(painterResource(R.drawable.ms_close), null, Modifier.size(18.dp)) }
        }
    }
}
