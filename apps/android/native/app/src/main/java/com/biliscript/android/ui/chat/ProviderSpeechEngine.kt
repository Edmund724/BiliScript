package com.biliscript.android.ui.chat

import android.content.Context
import android.media.MediaDataSource
import android.media.MediaPlayer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biliscript.android.ReaderHost
import com.biliscript.android.SpeechFailure
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private class SpeechAudio(private val data: ByteArray) : MediaDataSource() {
    override fun getSize() = data.size.toLong()
    override fun close() = Unit
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position < 0 || position >= data.size) return -1
        val start = position.toInt()
        val count = minOf(data.size - start, size)
        data.copyInto(buffer, offset, start, start + count)
        return count
    }
}

internal suspend fun playAudio(data: ByteArray, rate: Float, volume: Float) {
    val player = MediaPlayer()
    val ended = CompletableDeferred<Unit>()
    try {
        player.setDataSource(SpeechAudio(data))
        player.setVolume(volume, volume)
        player.setOnErrorListener { _, _, _ ->
            ended.completeExceptionally(IOException())
            true
        }
        player.setOnPreparedListener {
            if (!ended.isCompleted) {
                try {
                    it.playbackParams = it.playbackParams.setSpeed(rate)
                    it.start()
                } catch (e: RuntimeException) {
                    ended.completeExceptionally(e)
                }
            }
        }
        player.setOnCompletionListener { ended.complete(Unit) }
        player.prepareAsync()
        ended.await()
    } finally {
        player.setOnPreparedListener(null)
        player.release()
    }
}

internal class ProviderSpeechEngine(
    private val context: Context,
    private val host: ReaderHost,
    private val scope: CoroutineScope
) : ChatSpeechEngine {
    private var system: AndroidChatSpeechEngine? = null
    private var job: Job? = null
    var fallback by mutableStateOf<Retry?>(null)
        private set

    class Retry(val message: String, val useSystem: () -> Unit)

    override fun speak(chunks: List<String>, onDone: () -> Unit, onError: () -> Unit) {
        job = scope.launch {
            val diagnostic = host.storage.feedback.task("speech")
            try {
                val config = JSONObject(host.dispatch("prepareSpeech", JSONArray().put(chunks.joinToString("\n"))))
                val id = config.getString("id")
                val volume = config.getDouble("volume").toFloat()
                val rate = config.getDouble("rate")
                fun useSystem() {
                    fallback = null
                    system?.release()
                    system = AndroidChatSpeechEngine(context, rate.toFloat(), volume, config.getString("voice")).also {
                        it.speak(chunks, onDone) {
                            scope.launch { host.storage.feedback.task("speech").finish(failed = true) }
                            onError()
                        }
                    }
                }
                ensureActive()
                if (id.isBlank()) {
                    useSystem()
                    return@launch
                }
                val parts = config.getJSONArray("chunks")
                var played = false
                try {
                    for (i in 0 until parts.length()) {
                        ensureActive()
                        diagnostic.signal("stage", "synthesis")
                        val audio = host.synthesizeSpeech(id, parts.getString(i), diagnostic, rate)
                        ensureActive()
                        diagnostic.signal("stage", "playback")
                        playAudio(audio.bytes, if (audio.speedApplied) 1f else rate.toFloat(), volume)
                        played = true
                    }
                    onDone()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (e: Exception) {
                    ensureActive()
                    if (played) diagnostic.signal("partial", "unknown")
                    diagnostic.finish(failed = !played)
                    val message = (e as? SpeechFailure)?.notice ?: "合成或播放失败，请检查网络和平台设置。"
                    fallback = Retry(message, ::useSystem)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                ensureActive()
                diagnostic.finish(failed = true)
                onError()
            }
        }
    }

    override fun stop() {
        fallback = null
        job?.cancel()
        job = null
        system?.stop()
    }

    override fun release() {
        stop()
        system?.release()
        system = null
    }
}
