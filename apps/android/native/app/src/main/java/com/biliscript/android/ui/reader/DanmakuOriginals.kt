package com.biliscript.android.ui.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ExpandMore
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
import com.biliscript.android.model.optDoubleOrNull
import com.biliscript.android.model.optNullableInt
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import org.json.JSONObject

private data class Original(val seconds: Double, val text: String)
private data class MergedDanmaku(val label: String, val originals: List<Original>)

private fun JSONObject.original(): Original? {
    val time = optDoubleOrNull("timeSec")?.takeIf { it >= 0 } ?: return null
    val text = (opt("content") as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return Original(time, text)
}

private fun JSONObject.mergedDanmaku() = buildList {
    for (key in listOf("upItems", "featuredItems")) {
        val items = optJSONArray(key) ?: continue
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val variants = item.optJSONArray("variants") ?: continue
            val main = item.original() ?: continue
            val count = item.optInt("count")
            if (count < 2) continue
            val originals = buildList {
                add(main)
                for (j in 0 until minOf(variants.length(), count - 1, 2)) {
                    variants.optJSONObject(j)?.original()?.let { add(it) }
                }
            }.distinctBy { it.text }
            if (originals.size < 2) continue
            val label = buildString {
                if (key == "upItems") append("UP 主 · ")
                append("合并 $count 条")
                item.optNullableInt("likes")?.let { append(" · 合计 $it 赞") }
            }
            add(MergedDanmaku(label, originals))
        }
    }
}

@Composable
internal fun DanmakuOriginals(digest: JSONObject, onJumpToBilibili: (Double) -> Unit) {
    val groups = remember(digest) { digest.mergedDanmaku() }
    if (groups.isEmpty()) return
    var expanded by remember(digest) { mutableStateOf(false) }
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
                if (expanded) Icons.Outlined.ExpandMore else Icons.AutoMirrored.Outlined.KeyboardArrowRight,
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
