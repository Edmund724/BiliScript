package com.biliscript.mobile.reader

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray

internal data class TranslationCue(val from: Double, val end: Double, val content: String)

internal class TranslationProfile(
    val model: String,
    providerId: String,
    presetId: String,
    protocol: String,
    baseUrl: String
) {
    val binding: String = buildJsonArray {
        add(providerId)
        add(presetId)
        add(protocol)
        add(baseUrl)
    }.toString().encodeToByteArray().sha256Hex()

    override fun equals(other: Any?): Boolean =
        other is TranslationProfile && model == other.model && binding == other.binding

    override fun hashCode(): Int = 31 * model.hashCode() + binding.hashCode()
}

// 字幕源、时间轴或翻译模型变化都要重新生成。换密钥不影响已完成的译文。
internal fun translationCueFingerprint(
    clip: String,
    trackCode: String,
    cues: List<TranslationCue>,
    target: String,
    profile: TranslationProfile
): String = buildJsonArray {
    add(1)
    add(clip)
    add(trackCode)
    add(profile.binding)
    add(profile.model)
    add(target)
    cues.forEach { cue ->
        add(cue.from)
        add(cue.end)
        add(cue.content)
    }
}.toString().encodeToByteArray().sha256Hex()

@Serializable
private data class StoredTranslation(val revision: String, val lines: List<String>)

internal class TranslationCacheStore(
    private val archive: TranslationArchive?,
    private val clip: String,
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

    fun revision(
        trackCode: String,
        cues: List<TranslationCue>,
        target: String,
        profile: TranslationProfile
    ): String = translationCueFingerprint(clip, trackCode, cues, target, profile)

    suspend fun readLines(
        trackCode: String,
        cues: List<TranslationCue>,
        target: String,
        profile: TranslationProfile
    ): List<String>? = withContext(Dispatchers.Default) {
        val storage = archive ?: return@withContext null
        val data = storage.readTranslation(clip, trackCode, target) ?: return@withContext null
        val row = try {
            Json.decodeFromString<StoredTranslation>(data)
        } catch (_: IllegalArgumentException) {
            return@withContext null
        }
        if (row.lines.size != cues.size || row.lines.any { it.isBlank() } ||
            row.revision != revision(trackCode, cues, target, profile)
        ) return@withContext null
        row.lines
    }

    suspend fun saveLines(
        trackCode: String,
        cues: List<TranslationCue>,
        target: String,
        lines: List<String>,
        profile: TranslationProfile
    ): Boolean = withContext(Dispatchers.Default) {
        val storage = archive ?: return@withContext false
        require(cues.size == lines.size && lines.all { it.isNotBlank() })
        val value = StoredTranslation(revision(trackCode, cues, target, profile), lines)
        storage.saveTranslation(clip, trackCode, target, Json.encodeToString(value))
    }
}
