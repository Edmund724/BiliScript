package com.biliscript.mobile.reader

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.ensureActive

internal class PartSearchActions(
    val multi: Boolean,
    val season: Boolean,
    val search: suspend (PartSearchRequest) -> List<PartSearchResult>,
    val onJump: (PartSearchTarget) -> Unit
)

@Composable
internal fun PartSearchScopes(actions: PartSearchActions, scope: String, onSelect: (String) -> Unit) {
    ReaderSegments(
        options = buildList {
            add(BiliSegmentOption("local", "当前", "part_search_local"))
            if (actions.multi) add(BiliSegmentOption("video", "搜全 P", "part_search_video"))
            if (actions.season) add(BiliSegmentOption("season", "搜合集", "part_search_season"))
        },
        selected = scope,
        onSelect = onSelect,
        enabled = true,
        role = Role.RadioButton,
        modifier = Modifier.fillMaxWidth()
    )
}

@Composable
internal fun PartSearchResults(
    request: PartSearchRequest,
    search: suspend (PartSearchRequest) -> List<PartSearchResult>,
    onCancel: () -> Unit,
    onJump: (PartSearchTarget) -> Unit
) {
    val response by produceState<Result<List<PartSearchResult>>?>(null, request) {
        value = try {
            Result.success(search(request))
        } catch (e: Exception) {
            ensureActive()
            Result.failure(e)
        }
    }
    val results = response?.getOrNull()
    if (results == null) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(
                horizontal = BiliScriptTheme.pageGutter,
                vertical = BiliScriptSpacing.related
            ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            if (response == null) {
                BiliStatusDot("正在搜索原文字幕…", BiliStatusTone.ACCENT, Modifier.weight(1f))
                BiliSecondaryButton("取消", onCancel, Modifier.testTag("part_search_cancel"))
            } else {
                Text(
                    "未能读取分集字幕，请检查网络后重试。",
                    modifier = Modifier.weight(1f),
                    color = BiliScriptTheme.colors.danger,
                    style = MaterialTheme.typography.bodySmall
                )
                BiliSecondaryButton("返回", onCancel)
            }
        }
        return
    }
    val colors = BiliScriptTheme.colors
    val (covered, skipped) = remember(results) {
        results.partition { it.status == "covered" }
    }
    val coverage = remember(results) {
        val total = covered.sumOf { it.hits.size }
        "命中 ${total} 处 · 已查 ${covered.size} 项" + if (skipped.isEmpty()) "" else " · 未覆盖 ${skipped.size} 项"
    }
    BiliLazyColumn(
        modifier = Modifier.fillMaxSize().testTag("part_search_results"),
        contentPadding = subtitlePadding(LocalBottomOverlayPadding.current + BiliScriptSpacing.group),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        item {
            Text(
                coverage, Modifier.padding(BiliScriptSpacing.related),
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.textSecondary
            )
        }
        covered.forEach { result ->
            val entry = result.entry
            val cid = entry.cid ?: return@forEach
            val page = entry.pageIndex ?: return@forEach
            val label = entry.label(request.scope)
            itemsIndexed(result.hits) { index, hit ->
                Column(
                    modifier = Modifier.fillMaxWidth()
                        .testTag("part_search_hit_${entry.index}_${page}_$index")
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .clickable(role = Role.Button) {
                            onJump(PartSearchTarget(entry.bvid, cid, page, hit.from))
                        }
                        .padding(BiliScriptSpacing.related),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    Text(
                        "$label · ${formatTimestampSeconds(hit.from)} · ${entry.title}",
                        style = tabularNumberStyle(MaterialTheme.typography.labelLarge),
                        color = colors.timeAccent,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    hit.before?.let { ContextLine(it) }
                    Text(
                        highlightQueryMatches(hit.content, request.keyword, colors.accentSoft, colors.accent).readingBody(),
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textPrimary
                    )
                    hit.after?.let { ContextLine(it) }
                }
            }
        }
        itemsIndexed(skipped) { _, result ->
            val entry = result.entry
            val reason = when (result.status) {
                "no-subtitles" -> "无原生字幕"
                "blocked" -> "访问受限"
                "filtered" -> "标题不匹配"
                else -> "读取失败"
            }
            Text(
                "${entry.label(request.scope)} · $reason · ${entry.title}",
                Modifier.padding(BiliScriptSpacing.related),
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
        }
    }
}

private fun PartSearchEntry.label(scope: String): String = listOfNotNull(
    if (scope == "season") "第 $index 集" else null,
    pageIndex?.let { "P$it" }
).joinToString(" · ")

@Composable
private fun ContextLine(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = BiliScriptTheme.colors.textSecondary
    )
}
