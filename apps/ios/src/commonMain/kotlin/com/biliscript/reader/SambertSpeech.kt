package com.biliscript.reader

import com.biliscript.mobile.core.SAMBERT_FAILURE_MESSAGE
import com.biliscript.mobile.core.SambertEvent
import com.biliscript.mobile.core.SambertSpeechSession

// WebSocket 一个连接只承载一个 worker 生成的 Sambert 任务。
internal class SambertSpeech(val request: NativeRequest, val body: String) {
    private val session = SambertSpeechSession(body, MAX_SPEECH_BYTES)

    fun append(bytes: ByteArray) {
        require(session.append(bytes))
    }

    fun event(message: String): ByteArray? = when (val result = session.onMessage(message)) {
        SambertEvent.Continue -> null
        is SambertEvent.Finished -> result.audio
        SambertEvent.TaskFailed -> throw SpeechFailure(SAMBERT_FAILURE_MESSAGE)
        SambertEvent.InvalidProtocol -> throw IllegalArgumentException("Sambert 协议事件无效。")
    }
}
