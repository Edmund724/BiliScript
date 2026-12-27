package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

private val languages = mapOf(
    "zh" to "中文", "en" to "English", "ja" to "日语", "ko" to "韩语",
    "de" to "德语", "fr" to "法语", "es" to "西班牙语", "ru" to "俄语",
    "it" to "意大利语", "pt" to "葡萄牙语", "tr" to "土耳其语", "el" to "希腊语",
    "id" to "印尼语", "ms" to "马来语"
)

// 每个视频的每条原轨各有一份状态。译文只缓存在当前阅读会话中。
internal class TranslationState(
    private val translator: SubtitleTranslator,
    private val scope: CoroutineScope,
    private val track: Transcript
) {
    private var profile by mutableStateOf<TranslationProfile?>(null)
    private val cache = mutableStateMapOf<String, List<String>>()
    private var target by mutableStateOf<String?>(null)
    val lines get() = if (profile === translator.translationProfile) target?.let { cache[it] } else null
    var running by mutableStateOf(false)
        private set
    var completed by mutableIntStateOf(0)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun select(language: String?) {
        if (running) return
        error = null
        target = language
        val current = translator.translationProfile ?: return
        if (profile !== current) {
            cache.clear()
            profile = current
        }
        if (language == null || language in cache) return
        running = true
        completed = 0
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val updates = Channel<Int>(Channel.CONFLATED)
            val stream = launch { for (count in updates) completed = count.coerceAtMost(track.cues.size) }
            try {
                val result = translator.translate(track, language) { updates.trySend(it) }
                if (result != null && current === translator.translationProfile) {
                    check(result.size == track.cues.size)
                    cache[language] = result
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
    fun Menu(enabled: Boolean) {
        if (translator.translationProfile == null) return
        var expanded by remember { mutableStateOf(false) }
        Box {
            TextButton(enabled = enabled, modifier = Modifier.testTag("translate"), onClick = { expanded = true }) {
                Text(if (lines == null) "翻译" else "双语")
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                if (lines != null) {
                    DropdownMenuItem(text = { Text("只看原文") }, modifier = Modifier.testTag("original"),
                        onClick = { expanded = false; select(null) })
                }
                languages.forEach { (code, label) ->
                    DropdownMenuItem(text = { Text(label) }, modifier = Modifier.testTag("translate-" + code),
                        onClick = { expanded = false; select(code) })
                }
            }
        }
    }

    @Composable
    fun Status(enabled: Boolean, stop: () -> Unit) {
        if (!running && error == null) return
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            if (running) {
                Text("正在翻译 $completed / " + track.cues.size, Modifier.weight(1f), color = muted)
                TextButton(onClick = stop, modifier = Modifier.testTag("stop-translation")) { Text("停止") }
            } else {
                Text(error.orEmpty(), Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
                TextButton(enabled = enabled, onClick = { select(target) }) { Text("重试翻译") }
            }
        }
    }
}
