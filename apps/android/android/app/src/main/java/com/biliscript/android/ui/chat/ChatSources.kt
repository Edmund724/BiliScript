package com.biliscript.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ChatSearchSourceItem
import com.biliscript.android.model.ChatToolStep
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin

internal data class ChatSourcesSelection(
    val items: List<ChatSearchSourceItem>,
    val requestId: String? = null
)

internal fun collectChatSources(steps: List<ChatToolStep>): List<ChatSearchSourceItem> {
    val sources = linkedMapOf<String, ChatSearchSourceItem>()
    for (step in steps) {
        for (source in step.sources) {
            val key = source.url.ifBlank { source.title }
            val first = sources.getOrPut(key) { source }
            if (source.paid && !first.paid) sources[key] = first.copy(paid = true)
        }
    }
    return sources.values.toList()
}

private fun siteKey(source: ChatSearchSourceItem): String {
    val host = source.displayDomain.lowercase().trimEnd('.')
    return sourceSiteDomains.entries.firstOrNull { (domain, _) ->
        host == domain || host.endsWith(".$domain")
    }?.value ?: host
}

@Composable
private fun SiteBadge(site: String) {
    val colors = BiliScriptTheme.colors
    val path = remember(site) {
        sourceSitePaths[site]?.let { PathParser().parsePathString(it).toPath() }
    }
    Box(
        modifier = Modifier
            .clearAndSetSemantics {}
            .size(21.dp)
            .background(colors.canvas, CircleShape)
            .padding(1.dp)
            .background(colors.surface3, CircleShape),
        contentAlignment = Alignment.Center
    ) {
        if (path != null) {
            Canvas(Modifier.size(16.dp)) {
                scale(size.width / 16f, pivot = Offset.Zero) {
                    drawPath(path, colors.textPrimary)
                }
            }
        } else {
            Text(
                text = site.firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "?",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textSecondary
            )
        }
    }
}

@Composable
internal fun ChatSourcesButton(
    steps: List<ChatToolStep>,
    onShow: (List<ChatSearchSourceItem>) -> Unit
) {
    val sources = remember(steps) { collectChatSources(steps) }
    if (sources.isEmpty()) return
    val sites = remember(sources) {
        sources.asSequence().map(::siteKey).filter { it.isNotBlank() }.distinct().take(3).toList()
    }
    Row(
        modifier = Modifier
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .clickable(role = Role.Button, onClickLabel = "查看来源") { onShow(sources) }
            .padding(horizontal = BiliScriptSpacing.detail)
            .testTag("chat_search_sources_toggle"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        if (sites.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy((-5).dp)) {
                sites.forEach { SiteBadge(it) }
            }
        }
        Text("来源", style = MaterialTheme.typography.labelMedium, color = BiliScriptTheme.colors.textSecondary)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatSourcesSheet(
    sources: List<ChatSearchSourceItem>,
    onOpenUrl: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = colors.elevated,
        contentColor = colors.textPrimary,
        scrimColor = colors.scrim,
        shape = RoundedCornerShape(topStart = BiliScriptRadius.panel, topEnd = BiliScriptRadius.panel)
    ) {
        Column(Modifier.fillMaxHeight(0.5f)) {
            Text(
                text = "来源",
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.gutter).padding(bottom = BiliScriptSpacing.item),
                color = colors.textSecondary,
                style = MaterialTheme.typography.labelLarge
            )
            HorizontalDivider(color = colors.divider)
            BiliLazyColumn(Modifier.testTag("chat_search_sources_list"), compact = true) {
                itemsIndexed(sources) { index, source ->
                    if (index > 0) HorizontalDivider(Modifier.padding(horizontal = BiliScriptSpacing.gutter), color = colors.divider)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = source.url.isNotBlank(), role = Role.Button) {
                                onDismiss()
                                onOpenUrl(source.url)
                            }
                            .padding(BiliScriptSpacing.gutter)
                            .testTag("chat_search_source_item_$index"),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                        ) {
                            SiteBadge(siteKey(source))
                            Text(
                                text = source.displayDomain,
                                modifier = Modifier.weight(1f, fill = false),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (source.paid) Text("付费", style = MaterialTheme.typography.labelSmall, color = colors.textSecondary)
                        }
                        Text(
                            text = source.title,
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
