package com.biliscript.mobile.home

import androidx.compose.runtime.Immutable

internal enum class OpeningSource {
    INPUT,
    CLIPBOARD,
    EXTERNAL
}

@Immutable
internal data class HomeTags(
    val input: String = "home_video_input",
    val open: String = "home_open_button",
    val error: String = "home_input_error",
    val search: String = "home_history_search_input"
)

@Immutable
internal data class ShelfItem(
    val clipKey: String,
    val input: String,
    val title: String,
    val author: String,
    val coverUrl: String = "",
    val excerpt: String = "",
    val hasOverview: Boolean = false,
    val hasChat: Boolean = false,
    val recent: Boolean = true,
    val favorite: Boolean = false
)

internal enum class ShelfGroup(val label: String) {
    RECENT("最近"),
    FAVORITES("收藏")
}

internal class LibraryActions(
    val onToggleFavorite: (clipKey: String) -> Unit,
    val onRemoveRecent: (clipKey: String) -> Unit,
    val onDelete: (clipKey: String) -> Unit
)

internal fun List<ShelfItem>.shelfEntries(group: ShelfGroup, keyword: String, matchingOverviewKeys: Set<String>): List<ShelfItem> {
    val query = keyword.trim()
    return filter { item ->
        val included = when (group) {
            ShelfGroup.RECENT -> item.recent
            ShelfGroup.FAVORITES -> item.favorite
        }
        included && (query.isEmpty() || item.title.contains(query, true) ||
            item.author.contains(query, true) || item.input.contains(query, true) ||
            item.excerpt.contains(query, true) || item.clipKey in matchingOverviewKeys)
    }
}

private val BILI_CODE_REGEX = Regex("(BV[0-9A-Za-z]{6,}|av\\d+|ep\\d+|ss\\d+)", RegexOption.IGNORE_CASE)
private val EPISODE_STORAGE_REGEX = Regex("^(?:pgc|cheese)~(\\d+)$", RegexOption.IGNORE_CASE)

internal fun extractVideoDisplayCode(item: ShelfItem): String {
    val parts = item.clipKey.split('|')
    if (parts.size >= 2) {
        val idPart = parts[1].trim()
        EPISODE_STORAGE_REGEX.matchEntire(idPart)?.let { match ->
            return "ep${match.groupValues[1]}"
        }
        BILI_CODE_REGEX.find(idPart)?.let { return it.value }
    }
    BILI_CODE_REGEX.find(item.input)?.let { return it.value }
    return "Bilibili"
}
