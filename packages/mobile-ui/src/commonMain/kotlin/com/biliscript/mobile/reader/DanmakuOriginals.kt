package com.biliscript.mobile.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.ReaderIcons

internal class DanmakuOriginal(val seconds: Double, val text: String)

internal class MergedDanmaku(
    isUp: Boolean,
    count: Int,
    likes: Int?,
    val originals: List<DanmakuOriginal>
) {
    val label = buildString {
        if (isUp) append("UP 主 · ")
        append("合并 $count 条")
        likes?.let { append(" · 合计 $it 赞") }
    }
}

@Composable
internal fun DanmakuOriginals(groups: List<MergedDanmaku>, onJumpToBilibili: (Double) -> Unit) {
    if (groups.isEmpty()) return
    var expanded by remember(groups) { mutableStateOf(false) }
    val colors = BiliScriptTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
        Row(
            modifier = Modifier
                .heightIn(min = BiliScriptTouchMin)
                .clickable(role = Role.Button) { expanded = !expanded }
                .semantics { stateDescription = if (expanded) "已展开" else "已收起" },
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("合并弹幕原文", color = colors.textSecondary, style = MaterialTheme.typography.labelLarge)
            Icon(
                if (expanded) ReaderIcons.expandMore else ReaderIcons.keyboardArrowRight,
                contentDescription = null,
                tint = colors.textSecondary,
                modifier = Modifier.size(18.dp)
            )
        }
        if (expanded) groups.forEach { group ->
            Column {
                Text(group.label, color = colors.textSecondary, style = MaterialTheme.typography.labelMedium)
                group.originals.forEach { line ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        OverviewTimestampPill(line.seconds, onClick = { onJumpToBilibili(line.seconds) })
                        Text(line.text, color = colors.textPrimary, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}
