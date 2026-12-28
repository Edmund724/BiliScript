package com.biliscript.mobile.me

import kotlinx.serialization.json.*

private fun JsonObject.rows(key: String) = (get(key) as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
private fun JsonObject.optional(key: String) = text(key).ifEmpty { null }
private fun JsonObject.number(key: String) = text(key).toLongOrNull()
private fun JsonObject.int(key: String) = text(key).toIntOrNull()
private fun JsonObject.hasMore() = (get("hasMore") as? JsonPrimitive)?.booleanOrNull == true

internal fun parsePersonalFolders(raw: String): List<PersonalFolderItem> =
    Json.parseToJsonElement(raw).jsonObject.rows("folders").mapNotNull { row ->
        val id = row.optional("id") ?: return@mapNotNull null
        val kind = row.text("kind")
        PersonalFolderItem(
            id = id,
            title = row.optional("title") ?: return@mapNotNull null,
            count = (row.int("mediaCount") ?: 0).coerceAtLeast(0),
            kind = kind,
            seasonId = id.takeIf { kind == "collected_season" }
        )
    }

internal fun parsePersonalLibraryPage(raw: String): PersonalLibraryPage {
    val payload = Json.parseToJsonElement(raw).jsonObject
    val items = payload.rows("items").mapNotNull { row ->
        val bvid = row.optional("bvid")
        val aid = row.number("aid") ?: 0L
        if (bvid == null && aid <= 0L) return@mapNotNull null
        PersonalLibraryItem(
            bvid = bvid ?: "av$aid",
            aid = aid,
            title = row.optional("title") ?: bvid ?: "av$aid",
            author = row.text("author"),
            durationSec = (row.int("durationSec") ?: 0).coerceAtLeast(0),
            coverUrl = row.optional("coverUrl"),
            input = if (bvid == null) "av$aid" else "https://www.bilibili.com/video/$bvid",
            extraMeta = row.optional("sourceLabel")
        )
    }
    return PersonalLibraryPage(
        items = items,
        hasMore = payload.hasMore(),
        page = (payload.int("page") ?: 1).coerceAtLeast(1),
        totalCount = payload["totalCount"]?.takeUnless { it == JsonNull }?.let {
            (payload.int("totalCount") ?: items.size).coerceAtLeast(0)
        }
    )
}

internal fun parseWatchHistoryPage(raw: String): WatchHistoryPage {
    val payload = Json.parseToJsonElement(raw).jsonObject
    val items = payload.rows("items").mapNotNull { row ->
        val bvid = row.text("bvid")
        val aid = (row.number("aid") ?: 0L).coerceAtLeast(0L)
        val epId = (row.number("epId") ?: row.number("epid") ?: 0L).coerceAtLeast(0L)
        val business = row.text("business")
        val id = when {
            bvid.isNotEmpty() -> bvid
            epId > 0L -> "ep$epId"
            aid > 0L -> "av$aid"
            else -> row.optional("id") ?: return@mapNotNull null
        }
        val input = row.optional("input") ?: when {
            business == "cheese" && epId > 0L -> "https://www.bilibili.com/cheese/play/ep$epId"
            business == "pgc" && epId > 0L -> "https://www.bilibili.com/bangumi/play/ep$epId"
            bvid.isNotEmpty() -> "https://www.bilibili.com/video/$bvid"
            epId > 0L -> "https://www.bilibili.com/bangumi/play/ep$epId"
            aid > 0L -> "https://www.bilibili.com/video/av$aid"
            else -> return@mapNotNull null
        }
        WatchHistoryItem(
            id = id,
            bvid = bvid,
            aid = aid,
            epId = epId,
            business = business,
            title = row.optional("title") ?: id,
            author = row.text("author"),
            durationSec = (row.int("durationSec") ?: 0).coerceAtLeast(0),
            progressSec = row.int("progressSec"),
            coverUrl = row.optional("coverUrl"),
            viewAtSec = (row.number("viewAtSec") ?: row.number("viewAt") ?: 0L).coerceAtLeast(0L),
            input = input,
            partTitle = row.optional("partTitle")
        )
    }
    val cursor = (payload["cursor"] as? JsonObject)?.let { row ->
        val max = (row.number("max") ?: 0L).coerceAtLeast(0L)
        val viewAt = (row.number("viewAt") ?: row.number("view_at") ?: 0L).coerceAtLeast(0L)
        val business = row.text("business")
        if (max == 0L && viewAt == 0L && business.isEmpty()) null else WatchHistoryCursor(max, viewAt, business)
    }
    return WatchHistoryPage(items, payload.hasMore(), cursor)
}
