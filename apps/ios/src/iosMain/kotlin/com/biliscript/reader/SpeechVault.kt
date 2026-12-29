package com.biliscript.reader

interface SpeechEntry {
    fun speechVault(): SpeechVault
}

// 仅由主应用的原生语音适配器读写。进入 worker 前由适配器逐项替换凭据引用。
interface SpeechVault {
    fun readSpeech(): String?
    fun requestSpeech(): String?
    fun saveSpeech(data: String): Boolean
}
