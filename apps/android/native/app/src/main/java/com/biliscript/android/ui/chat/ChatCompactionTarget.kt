package com.biliscript.android.ui.chat

import com.biliscript.android.ReaderHost
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

internal data class ChatCompactionTarget(
    private val host: ReaderHost,
    private val key: String,
    private val id: String
) {
    suspend fun available(): Boolean = try {
        id.isNotBlank() && host.dispatch("canCompactConversation", JSONArray().put(key).put(id)) == "true"
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        false
    }

    suspend fun compact(choice: ChatModelChoice): String {
        val input = JSONObject()
            .put("clipKey", key).put("conversationId", id)
            .put("providerId", choice.providerId).put("model", choice.model)
        return try {
            if (host.dispatch("compactConversation", JSONArray().put(input)) == "true") {
                "对话已压缩，原始记录已保留"
            } else {
                "当前对话无需压缩"
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            "对话压缩失败，原始记录已保留。请检查模型配置和网络后重试。"
        }
    }
}
