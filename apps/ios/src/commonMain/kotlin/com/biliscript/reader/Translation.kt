package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.ReaderSegments
import com.biliscript.mobile.theme.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

private val subtitleLanguages = listOf(
    BiliSegmentOption(false, "原文", "original"),
    BiliSegmentOption(true, "译文", "translated")
)

internal class TranslationState(
    private val reader: Reader,
    private val scope: CoroutineScope,
    private val track: Transcript
) {
    private var profile by mutableStateOf<TranslationProfile?>(null)
    private val cache = mutableStateMapOf<String, Transcript>()
    private var shown by mutableStateOf(false)
    private var retryLanguage: String? = null
    private var desired by mutableStateOf<String?>(null)
    var targets by mutableStateOf<TranslationTargets?>(null)
        private set
    val target get() = desired ?: targets?.default
    private val translated get() = if (profile === reader.translationProfile) target?.let { cache[it] } else null
    val display get() = if (shown) translated ?: track else track
    var running by mutableStateOf(false)
        private set
    private var completed by mutableIntStateOf(0)
    private var error by mutableStateOf<String?>(null)

    suspend fun configure() {
        val current = reader.translationProfile
        if (profile !== current) {
            cache.clear()
            profile = current
            shown = false
            error = null
        }
        if (current == null || targets != null) return
        try {
            targets = reader.translationTargets(track)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "无法获取翻译语言，请重试。"
        }
    }

    fun select(language: String) {
        if (running || language !in targets?.options.orEmpty()) return
        error = null
        if (shown) translate(language) else desired = language
    }

    private fun translate(language: String? = target) {
        if (running || language == null) return
        val current = reader.translationProfile ?: return
        error = null
        retryLanguage = language
        if (current === profile && language in cache) {
            desired = language
            shown = true
            return
        }
        running = true
        completed = 0
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val updates = Channel<Int>(Channel.CONFLATED)
            val stream = launch { for (count in updates) completed = count.coerceAtMost(track.cues.size) }
            try {
                val result = reader.translate(track, language) { updates.trySend(it) }
                if (result != null && current === reader.translationProfile) {
                    cache[language] = track.translated(language, result)
                    desired = language
                    shown = true
                }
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

    @Composable
    fun Switch(enabled: Boolean) {
        if (reader.translationProfile == null || targets == null || running) return
        if (translated != null) {
            ReaderSegments(
                options = subtitleLanguages,
                selected = shown,
                onSelect = { shown = it },
                enabled = enabled,
                role = Role.RadioButton,
                modifier = Modifier.width(116.dp).testTag("subtitle_language_switch")
            )
        } else {
            TextButton(enabled = enabled, modifier = Modifier.testTag("subtitle_translation_toggle"),
                onClick = { translate() }) { Text("翻译") }
        }
    }

    @Composable
    fun Status(enabled: Boolean) {
        if (!running && error == null) return
        Row(Modifier.fillMaxWidth().padding(horizontal = BiliScriptTheme.pageGutter),
            verticalAlignment = Alignment.CenterVertically) {
            if (running) {
                Text("正在翻译 $completed / " + track.cues.size, Modifier.weight(1f), color = BiliScriptTheme.colors.textSecondary)
                TextButton(onClick = reader::stop, modifier = Modifier.testTag("stop-translation")) { Text("停止") }
            } else {
                Text(error.orEmpty(), Modifier.weight(1f), color = BiliScriptTheme.colors.danger)
                TextButton(enabled = enabled, onClick = {
                    if (targets == null) scope.launch { configure() } else translate(retryLanguage)
                }) { Text("重试") }
            }
        }
    }
}
