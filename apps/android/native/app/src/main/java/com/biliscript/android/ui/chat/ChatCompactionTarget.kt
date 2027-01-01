package com.biliscript.android.ui.chat

import com.biliscript.android.ReaderHost
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject

internal data class ChatCompactionTarget(
    private val host: ReaderHost,
    private val key: String,
    private val id: String,
    private val segmentId: String? = null
) {
    suspend fun available(): Boolean = try {
        val args = JSONArray().put(key).put(id)
        segmentId?.let { args.put(it) }
        id.isNotBlank() && host.dispatch("canCompactConversation", args) == "true"
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        false
    }

    suspend fun compact(choice: ChatModelChoice): String {
        val input = JSONObject()
            .put("clipKey", key).put("conversationId", id)
            .put("providerId", choice.providerId).put("model", choice.model)
        segmentId?.let { input.put("activeSegmentId", it) }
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
