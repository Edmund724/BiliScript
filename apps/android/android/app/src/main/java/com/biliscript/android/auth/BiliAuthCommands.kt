package com.biliscript.android.auth

import android.content.Context
import com.biliscript.android.CoreRuntime
import com.biliscript.android.NativeHttp
import com.biliscript.android.ReaderHost
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.util.WeakHashMap

internal class BiliAuthRuntime(
    context: Context,
    private val http: NativeHttp = NativeHttp()
) : Closeable {
    private val runtime = CoreRuntime(context.applicationContext) {
        http.bind(this)
    }

    suspend fun probeBiliAccount(): String = evaluate(
        "biliscriptCore.auth.probeAccount().then(JSON.stringify)",
        "无法获取 B 站账号状态，请检查网络连接后重试。"
    )

    suspend fun queryPersonalLibrary(query: JSONObject): String = evaluate(
        "biliscriptCore.collections.query($query).then(JSON.stringify)",
        "无法读取 B 站个人片单，请检查登录状态和网络连接后重试。"
    )

    private suspend fun evaluate(expression: String, fallbackMessage: String): String = try {
        runtime.evaluate(expression)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        val detail = error.message?.takeIf {
            it.isNotBlank() && (it.contains("未登录") || it.contains("片单") || it.contains("目录"))
        }
        error(detail ?: fallbackMessage)
    }

    override fun close() {
        http.close()
        runBlocking { runtime.close() }
    }
}

private val authRuntimes = WeakHashMap<ReaderHost, BiliAuthRuntime>()

internal fun ReaderHost.registerAuthCommands(
    context: Context,
    http: NativeHttp = NativeHttp()
): BiliAuthRuntime = synchronized(authRuntimes) {
    authRuntimes[this]?.let { return it }
    val authRuntime = BiliAuthRuntime(context, http)
    register("probeBiliAccount") {
        authRuntime.probeBiliAccount()
    }
    register("queryPersonalLibrary") { args ->
        val query = when {
            args.length() == 0 || args.isNull(0) -> JSONObject()
            args.opt(0) is JSONObject -> args.getJSONObject(0)
            else -> throw IllegalArgumentException("个人片单查询参数必须是 JSON 对象。")
        }
        authRuntime.queryPersonalLibrary(query)
    }
    authRuntimes[this] = authRuntime
    authRuntime
}

internal fun ReaderHost.closeAuthCommands() {
    val runtime = synchronized(authRuntimes) { authRuntimes.remove(this) }
    runtime?.close()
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
