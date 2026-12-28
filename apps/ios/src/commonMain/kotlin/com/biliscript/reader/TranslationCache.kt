package com.biliscript.reader

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

// 译文属于阅读记录，随视频删除，不随临时音频或网络缓存清理。
interface TranslationArchive {
    fun readTranslation(clip: String, track: String, target: String): String?
    fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean
}

internal class TranslationProfile(service: ChatModel) {
    val model = service.name
    val binding = buildJsonArray {
        add(service.providerId)
        add(service.presetId)
        add(service.protocol)
        add(service.baseUrl)
    }.toString().encodeToByteArray().appleSha256().toHexString()
}

@Serializable
private data class StoredTranslation(val revision: String, val lines: List<String>)

internal class TranslationStore(
    private val archive: TranslationArchive, private val clip: String,
    private val rememberLanguage: (String) -> Unit = {}
) {
    private var owner: TranslationProfile? = null
    var preferredLanguage: String? = null
        private set

    fun bind(profile: TranslationProfile?) {
        if (owner === profile) return
        owner = profile
        preferredLanguage = null
    }

    fun select(language: String) {
        rememberLanguage(language)
        preferredLanguage = language
    }

    // 字幕源、时间轴或翻译模型变化都要重新生成。换密钥不影响已完成的译文。
    private fun revision(source: Transcript, target: String, profile: TranslationProfile): String =
        buildJsonArray {
            add(1)
            add(clip)
            add(source.code)
            add(profile.binding)
            add(profile.model)
            add(target)
            source.cues.forEach { cue ->
                add(cue.from)
                add(cue.end)
                add(cue.content)
            }
        }.toString().encodeToByteArray().appleSha256().toHexString()

    suspend fun read(source: Transcript, target: String, profile: TranslationProfile): Transcript? =
        withContext(Dispatchers.Default) {
            val data = archive.readTranslation(clip, source.code, target) ?: return@withContext null
            val row = try {
                Json.decodeFromString<StoredTranslation>(data)
            } catch (_: IllegalArgumentException) {
                return@withContext null
            }
            if (row.lines.size != source.cues.size || row.lines.any { it.isBlank() } ||
                row.revision != revision(source, target, profile)) return@withContext null
            source.translated(target, row.lines)
        }

    suspend fun save(source: Transcript, translated: Transcript, profile: TranslationProfile): Boolean =
        withContext(Dispatchers.Default) {
            val target = checkNotNull(translated.translatedTo)
            require(source.code == translated.code && source.cues.size == translated.cues.size)
            val lines = translated.cues.mapIndexed { index, cue ->
                val original = source.cues[index]
                require(original.from == cue.from && original.end == cue.end && cue.content.isNotBlank())
                cue.content
            }
            val value = StoredTranslation(revision(source, target, profile), lines)
            archive.saveTranslation(clip, source.code, target, Json.encodeToString(value))
        }
}
