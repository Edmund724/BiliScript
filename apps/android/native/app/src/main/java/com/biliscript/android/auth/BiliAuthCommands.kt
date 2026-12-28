package com.biliscript.android.auth

import com.biliscript.android.ReaderHost
import kotlinx.coroutines.CancellationException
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
