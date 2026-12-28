package com.biliscript.reader

import kotlinx.serialization.json.*

// WebSocket 一个连接只承载一个 worker 生成的 Sambert 任务。
internal class SambertSpeech(val request: NativeRequest, val body: String) {
    private val taskId = body.asObject().getValue("header").jsonObject.string("task_id")
    private val parts = mutableListOf<ByteArray>()
    private var count = 0

    fun append(bytes: ByteArray) {
        require(bytes.size <= MAX_SPEECH_BYTES - count)
        if (bytes.isNotEmpty()) {
            parts.add(bytes)
            count += bytes.size
        }
    }

    fun event(message: String): ByteArray? {
        val header = message.asObject().getValue("header").jsonObject
        require(header.string("task_id") == taskId)
        when (header.string("event")) {
            "task-failed" -> throw SpeechFailure("百炼朗读失败，请检查北京地域的业务空间和 API Key。")
            "task-finished" -> {
                require(count > 0)
                val audio = ByteArray(count)
                var offset = 0
                parts.forEach { item ->
                    item.copyInto(audio, offset)
                    offset += item.size
                }
                return audio
            }
            else -> return null
        }
    }
}
