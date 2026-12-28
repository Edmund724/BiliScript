package com.biliscript.reader

// 译文属于阅读记录，随视频删除，不随临时音频或网络缓存清理。
interface TranslationArchive {
    fun readTranslation(clip: String, track: String, target: String): String?
    fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean
}
