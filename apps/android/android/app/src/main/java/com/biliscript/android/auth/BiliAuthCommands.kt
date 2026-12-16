package com.biliscript.android.auth

import com.biliscript.android.ReaderHost
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.model.WatchHistoryCursor
import com.biliscript.android.model.WatchHistoryItem
import com.biliscript.android.model.WatchHistoryPage
import com.biliscript.android.model.optBooleanOrDefault
import com.biliscript.android.model.optIntOrDefault
import com.biliscript.android.model.optLongFlexible
import com.biliscript.android.model.optNullableInt
import com.biliscript.android.model.optNullableString
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

private val AUTH_DETAIL_KEYWORDS = listOf("未登录", "片单", "目录", "已关闭")
private val WATCH_HISTORY_DETAIL_KEYWORDS = listOf("未登录", "历史", "已关闭")

private suspend fun ReaderHost.evaluateAuthCore(
    expression: String,
    fallbackMessage: String,
    detailKeywords: List<String> = AUTH_DETAIL_KEYWORDS
): String = try {
    evaluateCore(expression)
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Exception) {
    val detail = error.message?.takeIf { message ->
        message.isNotBlank() && detailKeywords.any { message.contains(it) }
    }
    error(detail ?: fallbackMessage)
}

internal fun ReaderHost.registerAuthCommands() {
    register("probeBiliAccount") {
        evaluateAuthCore(
            "biliscriptCore.auth.probeAccount().then(JSON.stringify)",
            "无法获取 B 站账号状态，请检查网络连接后重试。"
        )
    }
    register("queryPersonalLibrary") { args ->
        val query = when {
            args.length() == 0 || args.isNull(0) -> JSONObject()
            args.opt(0) is JSONObject -> args.getJSONObject(0)
            else -> throw IllegalArgumentException("个人片单查询参数必须是 JSON 对象。")
        }
        evaluateAuthCore(
            "biliscriptCore.collections.query($query).then(JSON.stringify)",
            "无法读取 B 站个人片单，请检查登录状态和网络连接后重试。"
        )
    }
    register("queryFolderPreview") { args ->
        val id = JSONObject.quote(args.getString(0))
        val kind = JSONObject.quote(args.getString(1))
        evaluateAuthCore(
            "biliscriptCore.auth.queryFolderPreview($id, $kind).then(JSON.stringify)",
            "收藏预览加载失败，请检查网络连接后刷新。"
        )
    }
    register("queryWatchHistory") { args ->
        val query = when {
            args.length() == 0 || args.isNull(0) -> JSONObject()
            args.opt(0) is JSONObject -> args.getJSONObject(0)
            else -> throw IllegalArgumentException("观看历史查询参数必须是 JSON 对象。")
        }
        evaluateAuthCore(
            "biliscriptCore.auth.queryWatchHistory($query).then(JSON.stringify)",
            "无法读取 B 站观看历史，请检查登录状态和网络连接后重试。",
            WATCH_HISTORY_DETAIL_KEYWORDS
        )
    }
}

internal fun parsePersonalFolders(payload: JSONObject): List<PersonalFolderItem> {
    val array = payload.optJSONArray("folders") ?: return emptyList()
    return buildList(array.length()) {
        for (index in 0 until array.length()) {
            val row = array.optJSONObject(index) ?: continue
            val id = row.optString("id").trim()
            val title = row.optString("title").trim()
            val kind = row.optString("kind").trim()
            if (id.isEmpty() || title.isEmpty()) continue
            add(
                PersonalFolderItem(
                    id = id,
                    title = title,
                    count = row.optInt("mediaCount", 0).coerceAtLeast(0),
                    kind = kind,
                    seasonId = if (kind == "collected_season") id else null
                )
            )
        }
    }
}

internal fun parsePersonalLibraryPage(payload: JSONObject): PersonalLibraryPage {
    val array = payload.optJSONArray("items") ?: JSONArray()
    val items = buildList(array.length()) {
        for (index in 0 until array.length()) {
            val row = array.optJSONObject(index) ?: continue
            val bvid = row.optString("bvid").trim()
            val aid = row.optLong("aid", 0L)
            val title = row.optString("title").trim()
            if (bvid.isEmpty() && aid <= 0L) continue
            val input = if (bvid.isNotEmpty()) {
                "https://www.bilibili.com/video/$bvid"
            } else {
                "av$aid"
            }
            val sourceLabel = row.optString("sourceLabel").trim().ifEmpty { null }
            add(
                PersonalLibraryItem(
                    bvid = bvid.ifEmpty { "av$aid" },
                    aid = aid,
                    title = title.ifEmpty { bvid.ifEmpty { "av$aid" } },
                    author = row.optString("author").trim(),
                    durationSec = row.optInt("durationSec", 0).coerceAtLeast(0),
                    coverUrl = row.optNullableString("coverUrl"),
                    input = input,
                    extraMeta = sourceLabel
                )
            )
        }
    }
    val totalCount = if (payload.has("totalCount") && !payload.isNull("totalCount")) {
        payload.optInt("totalCount", items.size).coerceAtLeast(0)
    } else {
        null
    }
    return PersonalLibraryPage(
        items = items,
        hasMore = payload.optBoolean("hasMore", false),
        page = payload.optInt("page", 1).coerceAtLeast(1),
        totalCount = totalCount
    )
}

internal fun parseWatchHistoryPage(payload: JSONObject): WatchHistoryPage {
    val array = payload.optJSONArray("items") ?: JSONArray()
    val items = buildList(array.length()) {
        for (index in 0 until array.length()) {
            val row = array.optJSONObject(index) ?: continue
            val bvid = row.optNullableString("bvid")?.trim().orEmpty()
            val aid = row.optLongFlexible("aid", 0L).coerceAtLeast(0L)
            val epId = row.optLongFlexible("epId", row.optLongFlexible("epid", 0L)).coerceAtLeast(0L)
            val business = row.optNullableString("business")?.trim().orEmpty()
            val id = when {
                bvid.isNotEmpty() -> bvid
                epId > 0L -> "ep$epId"
                aid > 0L -> "av$aid"
                else -> row.optNullableString("id")?.trim().orEmpty()
            }
            if (id.isEmpty()) continue
            val input = row.optNullableString("input")?.trim()?.takeIf { it.isNotEmpty() } ?: when {
                business == "cheese" && epId > 0L -> "https://www.bilibili.com/cheese/play/ep$epId"
                business == "pgc" && epId > 0L -> "https://www.bilibili.com/bangumi/play/ep$epId"
                bvid.isNotEmpty() -> "https://www.bilibili.com/video/$bvid"
                epId > 0L -> "https://www.bilibili.com/bangumi/play/ep$epId"
                aid > 0L -> "https://www.bilibili.com/video/av$aid"
                else -> ""
            }
            if (input.isEmpty()) continue
            val title = row.optNullableString("title")?.trim().orEmpty().ifEmpty { id }
            val author = row.optNullableString("author")?.trim().orEmpty()
            val durationSec = row.optIntOrDefault("durationSec", 0).coerceAtLeast(0)
            val progressSec = row.optNullableInt("progressSec")
            val viewAtSec = row.optLongFlexible("viewAtSec", row.optLongFlexible("viewAt", 0L)).coerceAtLeast(0L)
            val partTitle = row.optNullableString("partTitle")?.trim()?.ifEmpty { null }
            add(
                WatchHistoryItem(
                    id = id,
                    bvid = bvid,
                    aid = aid,
                    epId = epId,
                    business = business,
                    title = title,
                    author = author,
                    durationSec = durationSec,
                    progressSec = progressSec,
                    coverUrl = row.optNullableString("coverUrl"),
                    viewAtSec = viewAtSec,
                    input = input,
                    partTitle = partTitle
                )
            )
        }
    }
    val cursor = payload.optJSONObject("cursor")?.let { obj ->
        val max = obj.optLongFlexible("max", 0L).coerceAtLeast(0L)
        val viewAt = obj.optLongFlexible("viewAt", obj.optLongFlexible("view_at", 0L)).coerceAtLeast(0L)
        val business = obj.optNullableString("business")?.trim().orEmpty()
        if (max == 0L && viewAt == 0L && business.isEmpty()) {
            null
        } else {
            WatchHistoryCursor(max = max, viewAt = viewAt, business = business)
        }
    }
    return WatchHistoryPage(
        items = items,
        hasMore = payload.optBooleanOrDefault("hasMore", false),
        cursor = cursor
    )
}
