package com.biliscript.mobile.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal data class DictationPlatform(
    val key: String, val maxSeconds: Int, val notice: String, val confirmed: Boolean
)

internal data class RecordedSpeech(val pcm: ByteArray, val atLimit: Boolean)
internal class DictationNotice(val text: String) : Exception()

internal interface DictationHost {
    suspend fun prepare(): DictationPlatform
    suspend fun confirm(key: String)
    fun hasPermission(): Boolean
    suspend fun record(
        maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
    ): RecordedSpeech
    suspend fun transcribe(key: String, pcm: ByteArray): String
}

internal sealed interface DictationState {
    data object Text : DictationState
    data object Preparing : DictationState
    data class Consent(val platform: DictationPlatform) : DictationState
    data object Permission : DictationState
    class Recording(val platform: DictationPlatform) : DictationState {
        val released = CompletableDeferred<Unit>()
        var cancelling by mutableStateOf(false)
        var seconds by mutableIntStateOf(0)
        var levels by mutableStateOf(FloatArray(32))
    }
    data class Review(val platform: DictationPlatform, val pcm: ByteArray, val error: String?) : DictationState
    data object Transcribing : DictationState
}

internal class ChatDictation(
    private val scope: CoroutineScope,
    private val host: DictationHost,
    private val currentText: () -> String?,
    private val insert: (String) -> Unit
) {
    var state by mutableStateOf<DictationState>(DictationState.Text)
        private set
    var warning by mutableStateOf<String?>(null)
        private set
    val active get() = state != DictationState.Text
    private var job: Job? = null
    var byTap by mutableStateOf(false)
        private set
    var promptAgain by mutableStateOf(false)
        private set

    fun cancel() {
        job?.cancel()
        job = null
        state = DictationState.Text
        clearNotices()
    }

    fun clearNotices() {
        promptAgain = false
        warning = null
    }

    // 权限检查可能同步结束。先登记当前任务，避免覆盖紧接着启动的录音或转写。
    private fun runTask(block: suspend CoroutineScope.() -> Unit) {
        val task = scope.launch(start = CoroutineStart.LAZY, block = block)
        job = task
        task.start()
    }

    private fun prepare(block: suspend CoroutineScope.() -> Unit) {
        state = DictationState.Preparing
        runTask {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive()
                cancel()
                warning = (e as? DictationNotice)?.text ?: "无法准备语音输入，请检查语音转写设置后重试。"
            }
        }
    }

    fun start(byTap: Boolean, onStarted: () -> Unit) {
        if (active || currentText()?.isEmpty() != true) return
        this.byTap = byTap
        clearNotices()
        prepare {
            val platform = host.prepare()
            ensureActive()
            when {
                !platform.confirmed -> state = DictationState.Consent(platform)
                !host.hasPermission() -> state = DictationState.Permission
                else -> record(platform, onStarted)
            }
        }
    }

    fun confirm() {
        val consent = state as? DictationState.Consent ?: return
        prepare {
            host.confirm(consent.platform.key)
            ensureActive()
            if (host.hasPermission()) promptAfterAuthorization()
            else state = DictationState.Permission
        }
    }

    private fun promptAfterAuthorization() {
        state = DictationState.Text
        promptAgain = true
    }

    fun permissionResult(granted: Boolean) {
        if (state != DictationState.Permission) return
        if (granted) return promptAfterAuthorization()
        cancel()
        warning = "语音输入需要麦克风权限，请在系统设置中允许 BiliScript 使用麦克风后重试。"
    }

    private fun record(platform: DictationPlatform, onStarted: () -> Unit) {
        val recording = DictationState.Recording(platform)
        state = recording
        runTask {
            var firstFrame = true
            val speech = try {
                host.record(platform.maxSeconds, recording.released) { seconds, level ->
                    if (firstFrame) {
                        firstFrame = false
                        if (!recording.released.isCompleted && !recording.cancelling) onStarted()
                    }
                    recording.seconds = seconds
                    recording.levels = recording.levels.copyOf().apply {
                        copyInto(this, startIndex = 1)
                        this[lastIndex] = level
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                ensureActive()
                cancel()
                warning = "录音已取消，请检查麦克风连接和权限后重试。"
                return@runTask
            }
            ensureActive()
            if (speech.atLimit && !byTap) {
                state = DictationState.Review(platform, speech.pcm, null)
            } else {
                transcribe(platform, speech.pcm)
            }
        }
    }

    fun release(discard: Boolean) {
        if (state == DictationState.Preparing) return cancel()
        val recording = state as? DictationState.Recording ?: return
        if (discard) cancel() else recording.released.complete(Unit)
    }

    fun retry() {
        val review = state as? DictationState.Review ?: return
        transcribe(review.platform, review.pcm)
    }

    private fun transcribe(platform: DictationPlatform, pcm: ByteArray) {
        if (state !is DictationState.Recording && state !is DictationState.Review) return
        if (currentText()?.isEmpty() != true) return cancel()
        state = DictationState.Transcribing
        runTask {
            val text = try {
                host.transcribe(platform.key, pcm)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ensureActive()
                val message = (e as? DictationNotice)?.text ?: "语音转写失败，请检查网络和平台设置后重试。"
                state = DictationState.Review(platform, pcm, message)
                return@runTask
            }
            ensureActive()
            if (currentText()?.isEmpty() == true) insert(text)
            cancel()
        }
    }
}
