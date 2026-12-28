package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.reader.SubtitleLanguageSwitch
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

internal class TranslationState(
    private val reader: Reader,
    private val scope: CoroutineScope,
    private val track: Transcript
) {
    private var profile by mutableStateOf<TranslationProfile?>(null)
    private val cache = mutableStateMapOf<String, Transcript>()
    private var shown by mutableStateOf(false)
    private var retryLanguage: String? = null
    private var preferred: String? = null
    private var failedSave: Transcript? = null
    private var stopped = false
    private var desired by mutableStateOf<String?>(null)
    var targets by mutableStateOf<TranslationTargets?>(null)
        private set
    val target get() = desired ?: targets?.default
    private val translated get() = if (profile === reader.translationProfile) target?.let { cache[it] } else null
    val translationAvailable get() = translated != null
    val display get() = if (shown) translated ?: track else track
    var running by mutableStateOf(false)
        private set
    var job: Job? = null
        private set
    private var completed by mutableIntStateOf(0)
    private var error by mutableStateOf<String?>(null)

    suspend fun configure() {
        val current = reader.translationProfile
        val store = reader.translations
        store?.bind(current)
        if (profile !== current || preferred != store?.preferredLanguage) {
            if (profile !== current) cache.clear()
            profile = current
            preferred = store?.preferredLanguage
            targets = null
            desired = null
            retryLanguage = null
            failedSave = null
            shown = false
            error = null
        }
        if (current == null || targets != null) return
        try {
            val available = reader.translationTargets(track)
            val restored = store?.read(track, available.default, current)
            if (current !== reader.translationProfile) return
            if (restored != null) cache[available.default] = restored
            targets = available
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法获取翻译语言，请重试。"
        }
    }

    fun select(language: String) {
        if (running || language !in targets?.options.orEmpty()) return
        val store = reader.translations
        store?.select(language)
        preferred = store?.preferredLanguage
        error = null
        failedSave = null
        if (shown) translate(language) else desired = language
    }

    private suspend fun persist(value: Transcript, current: TranslationProfile) {
        val store = reader.translations ?: return
        val saved = store.save(track, value, current)
        if (current !== reader.translationProfile) return
        failedSave = value.takeUnless { saved }
        error = if (saved) null else "译文已完成，未能保存到本机。"
    }

    private fun translate(language: String? = target) {
        if (running || language == null) return
        val current = reader.translationProfile ?: return
        if (current !== profile) return
        error = null
        retryLanguage = language
        if (language in cache) {
            desired = language
            shown = true
            return
        }
        stopped = false
        running = true
        completed = 0
        job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val updates = Channel<Int>(Channel.CONFLATED)
            val stream = launch { for (count in updates) completed = count.coerceAtMost(track.cues.size) }
            try {
                val restored = reader.translations?.read(track, language, current)
                if (stopped || current !== reader.translationProfile) return@launch
                val value = restored ?: reader.translate(track, language) { updates.trySend(it) }
                    ?.let { track.translated(language, it) } ?: return@launch
                if (stopped || current !== reader.translationProfile) return@launch
                cache[language] = value
                desired = language
                shown = true
                if (restored == null) persist(value, current)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = "翻译失败，请检查网络和模型设置。"
            } finally {
                updates.close()
                stream.cancel()
                running = false
            }
        }
    }

    fun stop() {
        if (!running) return
        stopped = true
        reader.stop()
    }

    @Composable
    fun Switch(enabled: Boolean) {
        if (reader.translationProfile == null || targets == null || running) return
        val available = translationAvailable
        SubtitleLanguageSwitch(available, shown, enabled) {
            if (available) shown = !shown else translate()
        }
    }

    @Composable
    fun Status(enabled: Boolean) {
        if (!running && error == null) return
        Row(Modifier.fillMaxWidth().padding(horizontal = BiliScriptTheme.pageGutter),
            verticalAlignment = Alignment.CenterVertically) {
            if (running) {
                Text("正在翻译 $completed / " + track.cues.size, Modifier.weight(1f), color = BiliScriptTheme.colors.textSecondary)
                TextButton(onClick = ::stop, modifier = Modifier.testTag("stop-translation")) { Text("停止") }
            } else {
                Text(error.orEmpty(), Modifier.weight(1f), color = BiliScriptTheme.colors.danger)
                TextButton(enabled = enabled, onClick = {
                    val pending = failedSave
                    val current = profile
                    when {
                        pending != null && current != null -> scope.launch { persist(pending, current) }
                        targets == null -> scope.launch { configure() }
                        else -> translate(retryLanguage)
                    }
                }) { Text("重试") }
            }
        }
    }
}
