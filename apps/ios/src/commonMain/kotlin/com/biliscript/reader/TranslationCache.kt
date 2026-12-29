package com.biliscript.reader

import com.biliscript.mobile.reader.TranslationArchive
import com.biliscript.mobile.reader.TranslationCacheStore
import com.biliscript.mobile.reader.TranslationCue
import com.biliscript.mobile.reader.TranslationProfile as SharedTranslationProfile

internal typealias TranslationProfile = SharedTranslationProfile

internal fun TranslationProfile(service: ChatModel): TranslationProfile = SharedTranslationProfile(
    model = service.name,
    providerId = service.providerId,
    presetId = service.presetId,
    protocol = service.protocol,
    baseUrl = service.baseUrl
)

internal class TranslationStore(
    archive: TranslationArchive,
    clip: String,
    rememberLanguage: (String) -> Unit = {}
) {
    private val cache = TranslationCacheStore(archive, clip, rememberLanguage)
    val preferredLanguage: String? get() = cache.preferredLanguage

    fun bind(profile: TranslationProfile?) = cache.bind(profile)

    fun select(language: String) = cache.select(language)

    suspend fun read(source: Transcript, target: String, profile: TranslationProfile): Transcript? =
        cache.readLines(source.code, source.translationCues(), target, profile)
            ?.let { source.translated(target, it) }

    suspend fun save(source: Transcript, translated: Transcript, profile: TranslationProfile): Boolean {
        val target = checkNotNull(translated.translatedTo)
        require(source.code == translated.code && source.cues.size == translated.cues.size)
        val lines = translated.cues.mapIndexed { index, cue ->
            val original = source.cues[index]
            require(original.from == cue.from && original.end == cue.end && cue.content.isNotBlank())
            cue.content
        }
        return cache.saveLines(source.code, source.translationCues(), target, lines, profile)
    }

    private fun Transcript.translationCues() = cues.map { TranslationCue(it.from, it.end, it.content) }
}
