package com.biliscript.mobile.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

internal const val SAMBERT_MAX_AUDIO_BYTES = 16 * 1024 * 1024
internal const val SAMBERT_FAILURE_MESSAGE = "百炼朗读失败，请检查北京地域的业务空间和 API Key。"

internal sealed interface SambertEvent {
    data object Continue : SambertEvent
    class Finished(val audio: ByteArray) : SambertEvent
    data object TaskFailed : SambertEvent
    data object InvalidProtocol : SambertEvent
}

// WebSocket 一个连接只承载一个 worker 生成的 Sambert 任务。
internal class SambertSpeechSession(
    body: String,
    private val maxBytes: Int = SAMBERT_MAX_AUDIO_BYTES
) {
    private val taskId: String = extractTaskId(body)
        ?: throw IllegalArgumentException("Sambert request missing header.task_id")
    private val parts = mutableListOf<ByteArray>()
    private var totalBytes = 0

    fun append(bytes: ByteArray): Boolean {
        if (bytes.size > maxBytes - totalBytes) return false
        if (bytes.isNotEmpty()) {
            parts.add(bytes)
            totalBytes += bytes.size
        }
        return true
    }

    fun onMessage(message: String): SambertEvent {
        val header = runCatching {
            Json.parseToJsonElement(message).jsonObject["header"]?.jsonObject
        }.getOrNull() ?: return SambertEvent.InvalidProtocol
        val messageTaskId = (header["task_id"] as? JsonPrimitive)?.contentOrNull
        if (messageTaskId != taskId) return SambertEvent.InvalidProtocol
        return when ((header["event"] as? JsonPrimitive)?.contentOrNull) {
            "task-failed" -> SambertEvent.TaskFailed
            "task-finished" -> {
                if (totalBytes <= 0) return SambertEvent.InvalidProtocol
                val audio = ByteArray(totalBytes)
                var offset = 0
                for (chunk in parts) {
                    chunk.copyInto(audio, offset)
                    offset += chunk.size
                }
                SambertEvent.Finished(audio)
            }
            else -> SambertEvent.Continue
        }
    }

    private companion object {
        fun extractTaskId(body: String): String? = runCatching {
            val header = Json.parseToJsonElement(body).jsonObject["header"] as? JsonObject ?: return null
            (header["task_id"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }
        }.getOrNull()
    }
}
