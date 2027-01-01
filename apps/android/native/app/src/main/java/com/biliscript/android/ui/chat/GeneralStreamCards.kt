package com.biliscript.android.ui.chat

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder
import java.util.Calendar

private const val LEGACY_GENERAL_SEGMENT_ID = "legacy"
internal const val GENERAL_SEGMENT_TIMEOUT_MS = 30L * 60_000L

private val NEW_SEGMENT_CMD_RE = Regex("^/new$", RegexOption.IGNORE_CASE)
private val CODE_FENCE_RE = Regex("```[\\s\\S]*?```")
private val INLINE_CODE_RE = Regex("`([^`]+)`")
private val MD_IMAGE_RE = Regex("!\\[[^\\]]*]\\([^)]*\\)")
private val MD_LINK_RE = Regex("\\[([^\\]]+)]\\([^)]*\\)")
private val MD_PREFIX_RE = Regex("(?m)^\\s{0,3}(?:#{1,6}\\s+|[-*+]\\s+|\\d+\\.\\s+|>\\s+)")
private val MD_EMPH_RE = Regex("[*_~]+")
private val MULTI_SPACE_RE = Regex("\\s+")

internal fun isGeneralNewSegmentCommand(input: String): Boolean =
    NEW_SEGMENT_CMD_RE.matches(input.trim())

internal fun ChatMessageRecord.generalSegmentId(): String =
    rawExtraJson?.optString("segmentId", "")?.trim().orEmpty().ifEmpty { LEGACY_GENERAL_SEGMENT_ID }

internal fun ChatMessageRecord.generalCreatedAtMs(): Long {
    val raw = rawExtraJson?.optLong("createdAt", 0L) ?: 0L
    return if (raw > 0L) raw else 0L
}

internal fun findLatestGeneralSegmentId(messages: List<ChatMessageRecord>): String? =
    messages.lastOrNull()?.generalSegmentId()

internal fun shouldAutoStartGeneralSegmentOnOpen(
    messages: List<ChatMessageRecord>,
    activeSegmentId: String?,
    nowMs: Long = System.currentTimeMillis(),
    reopened: Boolean = true
): Boolean {
    if (messages.isEmpty() || activeSegmentId.isNullOrBlank()) return false
    val segmentMessages = messages.filter { it.generalSegmentId() == activeSegmentId }
    if (segmentMessages.isEmpty()) return false
    val lastTs = segmentMessages.asReversed().firstNotNullOfOrNull { it.generalCreatedAtMs().takeIf { ts -> ts > 0L } }
    if (lastTs != null && (nowMs - lastTs).coerceAtLeast(0L) >= GENERAL_SEGMENT_TIMEOUT_MS) {
        return true
    }
    if (reopened) {
        for (i in segmentMessages.lastIndex downTo 0) {
            when (segmentMessages[i].role) {
                "assistant" -> return true
                "user" -> return false
            }
        }
    }
    return false
}

@Immutable
internal data class GeneralSegmentCardUi(
    val segmentId: String,
    val title: String,
    val summary: String,
    val createdAtMs: Long,
    val updatedAtMs: Long,
    val dateKey: String,
    val dateLabel: String,
    val messageCount: Int,
    val thumbnailBase64: String? = null,
    val searchText: String
)

@Immutable
internal data class GeneralSegmentDateGroupUi(
    val dateKey: String,
    val dateLabel: String,
    val cards: List<GeneralSegmentCardUi>
)

private fun cleanCardSnippet(raw: String): String =
    raw.replace(CODE_FENCE_RE, " ")
        .replace(INLINE_CODE_RE, "$1")
        .replace(MD_IMAGE_RE, " ")
        .replace(MD_LINK_RE, "$1")
        .replace(MD_PREFIX_RE, "")
        .replace(MD_EMPH_RE, "")
        .replace(MULTI_SPACE_RE, " ")
        .trim()

private fun formatDateKey(ts: Long): String {
    val cal = Calendar.getInstance().apply { timeInMillis = ts }
    val y = cal.get(Calendar.YEAR)
    val m = cal.get(Calendar.MONTH) + 1
    val d = cal.get(Calendar.DAY_OF_MONTH)
    return "%04d-%02d-%02d".format(y, m, d)
}

private fun formatDateLabel(ts: Long, nowMs: Long): String {
    val target = Calendar.getInstance().apply { timeInMillis = ts }
    val now = Calendar.getInstance().apply { timeInMillis = nowMs }
    val targetStart = Calendar.getInstance().apply {
        set(target.get(Calendar.YEAR), target.get(Calendar.MONTH), target.get(Calendar.DAY_OF_MONTH), 0, 0, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis
    val todayStart = Calendar.getInstance().apply {
        set(now.get(Calendar.YEAR), now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH), 0, 0, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis
    val diffDays = ((todayStart - targetStart) / 86_400_000L).toInt()
    return when {
        diffDays == 0 -> "今天"
        diffDays == 1 -> "昨天"
        target.get(Calendar.YEAR) == now.get(Calendar.YEAR) ->
            "${target.get(Calendar.MONTH) + 1}月${target.get(Calendar.DAY_OF_MONTH)}日"
        else ->
            "${target.get(Calendar.YEAR)}年${target.get(Calendar.MONTH) + 1}月${target.get(Calendar.DAY_OF_MONTH)}日"
    }
}

internal fun buildGeneralSegmentCards(
    messages: List<ChatMessageRecord>,
    excludeSegmentIds: Set<String> = emptySet(),
    nowMs: Long = System.currentTimeMillis()
): List<GeneralSegmentCardUi> {
    val grouped = LinkedHashMap<String, MutableList<ChatMessageRecord>>()
    for (msg in messages) {
        val segId = msg.generalSegmentId()
        if (segId in excludeSegmentIds) continue
        grouped.getOrPut(segId) { mutableListOf() }.add(msg)
    }
    val result = ArrayList<GeneralSegmentCardUi>(grouped.size)
    for ((segmentId, list) in grouped) {
        var firstUser: ChatMessageRecord? = null
        var firstAssistant: ChatMessageRecord? = null
        var thumb: String? = null
        var createdAt = Long.MAX_VALUE
        var updatedAt = 0L
        var count = 0
        val searchParts = mutableListOf<String>()
        for (msg in list) {
            val ts = msg.generalCreatedAtMs()
            if (ts > 0L) {
                if (ts < createdAt) createdAt = ts
                if (ts > updatedAt) updatedAt = ts
            }
            if (msg.role == "user") {
                count += 1
                if (firstUser == null) firstUser = msg
                if (thumb == null) thumb = msg.images.firstNotNullOfOrNull { it.rawBase64().takeIf { b -> b.isNotBlank() } }
                searchParts.add(msg.displayUserText())
            } else if (msg.role == "assistant") {
                count += 1
                if (firstAssistant == null && msg.content.isNotBlank()) firstAssistant = msg
                if (msg.content.isNotBlank()) searchParts.add(msg.content)
            }
        }
        if (count == 0) continue
        val resolvedCreated = if (createdAt != Long.MAX_VALUE) createdAt else if (updatedAt > 0L) updatedAt else nowMs
        val resolvedUpdated = if (updatedAt > 0L) updatedAt else resolvedCreated
        val rawTitle = firstUser?.displayUserText()?.lineSequence()?.firstOrNull().orEmpty()
        val title = cleanCardSnippet(rawTitle).take(48).ifBlank { "通用对话" }
        val summary = firstAssistant?.content?.let(::cleanCardSnippet)?.take(96).orEmpty()
        result.add(
            GeneralSegmentCardUi(
                segmentId = segmentId,
                title = title,
                summary = summary,
                createdAtMs = resolvedCreated,
                updatedAtMs = resolvedUpdated,
                dateKey = formatDateKey(resolvedCreated),
                dateLabel = formatDateLabel(resolvedCreated, nowMs),
                messageCount = count,
                thumbnailBase64 = thumb,
                searchText = "$title\n$summary\n${searchParts.joinToString("\n")}".lowercase()
            )
        )
    }
    result.sortWith(compareBy<GeneralSegmentCardUi> { it.createdAtMs }.thenBy { it.updatedAtMs })
    return result
}

internal fun filterAndGroupGeneralCards(
    cards: List<GeneralSegmentCardUi>,
    query: String
): List<GeneralSegmentDateGroupUi> {
    val terms = query.trim().lowercase().split(MULTI_SPACE_RE).filter { it.isNotEmpty() }
    val filtered = if (terms.isEmpty()) cards else cards.filter { card ->
        terms.all { term -> card.searchText.contains(term) }
    }
    val groups = LinkedHashMap<String, MutableList<GeneralSegmentCardUi>>()
    val labels = HashMap<String, String>()
    for (card in filtered) {
        groups.getOrPut(card.dateKey) { mutableListOf() }.add(card)
        labels[card.dateKey] = card.dateLabel
    }
    return groups.map { (key, list) ->
        GeneralSegmentDateGroupUi(key, labels[key].orEmpty(), list)
    }
}

internal fun LazyListScope.generalSegmentCardsItems(
    allCards: List<GeneralSegmentCardUi>,
    groups: List<GeneralSegmentDateGroupUi>,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onOpenSegment: (String) -> Unit,
    onDeleteSegment: (String) -> Unit
) {
    if (allCards.isEmpty()) return
    item(key = "general_cards_search") {
        OutlinedTextField(
            value = searchQuery,
            onValueChange = onSearchQueryChange,
            singleLine = true,
            placeholder = { Text("搜索历史对话…") },
            leadingIcon = { Icon(ReaderIcons.search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            shape = RoundedCornerShape(BiliScriptRadius.md),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("general_cards_search_input")
        )
    }
    if (groups.isEmpty()) {
        item(key = "general_cards_empty") {
            Text(
                text = "没有匹配的历史对话",
                style = MaterialTheme.typography.bodySmall,
                color = BiliScriptTheme.colors.textSecondary,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = BiliScriptSpacing.section)
            )
        }
        return
    }
    for (group in groups) {
        item(key = "general_date_${group.dateKey}") {
            Text(
                text = group.dateLabel,
                style = MaterialTheme.typography.labelSmall,
                color = BiliScriptTheme.colors.textFaint,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = BiliScriptSpacing.detail)
            )
        }
        items(items = group.cards, key = { "general_card_${it.segmentId}" }) { card ->
            GeneralSegmentCardRow(
                card = card,
                onOpen = { onOpenSegment(card.segmentId) },
                onDelete = { onDeleteSegment(card.segmentId) }
            )
        }
    }
}

@Composable
private fun GeneralSegmentCardRow(
    card: GeneralSegmentCardUi,
    onOpen: () -> Unit,
    onDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val thumbBitmap = remember(card.thumbnailBase64) {
        card.thumbnailBase64?.let { raw ->
            runCatching {
                val bytes = android.util.Base64.decode(raw, android.util.Base64.DEFAULT)
                android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }.getOrNull()
        }
    }
    Surface(
        onClick = onOpen,
        shape = RoundedCornerShape(BiliScriptRadius.lg),
        color = colors.surface2,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("general_segment_card_${card.segmentId}")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.item),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = card.title,
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (card.summary.isNotBlank()) {
                    Text(
                        text = card.summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            if (thumbBitmap != null) {
                Image(
                    bitmap = thumbBitmap,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                )
            }
            BiliTouchIconButton(
                onClick = onDelete,
                contentDescription = "删除该段对话",
                tint = colors.textFaint
            ) {
                Icon(ReaderIcons.delete, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
internal fun GeneralSegmentDetailHeader(
    title: String,
    onBack: () -> Unit,
    onDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
            .testTag("general_segment_detail_header"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        BiliTouchIconButton(
            onClick = onBack,
            contentDescription = "返回主对话",
            tint = colors.textPrimary,
            modifier = Modifier.testTag("general_segment_detail_back")
        ) {
            Icon(ReaderIcons.arrowBack, contentDescription = null, modifier = Modifier.size(20.dp))
        }
        Text(
            text = title.ifBlank { "通用对话" },
            style = BiliScriptTheme.typography.strongTitle,
            color = colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        BiliTouchIconButton(
            onClick = onDelete,
            contentDescription = "删除该段对话",
            tint = colors.textSecondary,
            modifier = Modifier.testTag("general_segment_detail_delete")
        ) {
            Icon(ReaderIcons.delete, contentDescription = null, modifier = Modifier.size(18.dp))
        }
    }
}
