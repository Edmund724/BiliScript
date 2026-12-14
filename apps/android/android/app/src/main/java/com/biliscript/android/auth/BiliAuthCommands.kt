package com.biliscript.android.auth

import com.biliscript.android.ReaderHost
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

private suspend fun ReaderHost.evaluateAuthCore(expression: String, fallbackMessage: String): String = try {
    evaluateCore(expression)
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Exception) {
    val detail = error.message?.takeIf {
        it.isNotBlank() && (it.contains("未登录") || it.contains("片单") || it.contains("目录") || it.contains("已关闭"))
    }
    error(detail ?: fallbackMessage)
}

internal fun ReaderHost.registerAuthCommands() {
    if (!markAuthCommandsRegistered()) return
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
                    coverUrl = null,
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
