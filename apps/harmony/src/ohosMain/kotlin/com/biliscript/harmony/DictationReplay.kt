package com.biliscript.harmony

import com.biliscript.mobile.chat.*
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

private const val DICTATION_LOOPBACK = "http://127.0.0.1:19288"
private const val DICTATION_FIRST_ORIGIN = "https://dictation-first.replay.test"
private const val DICTATION_SECOND_ORIGIN = "https://dictation-second.replay.test"
private const val DICTATION_AI_ORIGIN = "https://dictation-ai.replay.test"

private val dictationRoutes = mapOf(
    DICTATION_FIRST_ORIGIN to "$DICTATION_LOOPBACK/first",
    DICTATION_SECOND_ORIGIN to "$DICTATION_LOOPBACK/second",
    DICTATION_AI_ORIGIN to "$DICTATION_LOOPBACK/ai"
)

private fun syntheticPcm16(seconds: Double = 1.0): ByteArray {
    val samples = (16_000 * seconds).toInt()
    val bytes = ByteArray(samples * 2)
    for (i in 0 until samples) {
        val sample = (sin(2.0 * PI * 440.0 * i / 16_000.0) * 12_000.0).roundToInt().coerceIn(-32768, 32767)
        bytes[i * 2] = (sample and 0xff).toByte()
        bytes[i * 2 + 1] = ((sample shr 8) and 0xff).toByte()
    }
    return bytes
}

private class ReplayDictationMicrophone : HarmonyDictationMicrophone {
    var permitted = false
    var grantOnRequest = false
    var starts = 0
    var releasedCount = 0
    var cancelledCount = 0
    var active = false

    override suspend fun checkPermission(): Boolean = permitted
    override suspend fun requestPermission(): Boolean {
        if (grantOnRequest) permitted = true
        return permitted
    }

    override suspend fun record(
        maxSeconds: Int,
        released: Deferred<Unit>,
        onFrame: (Int, Float) -> Unit
    ): RecordedSpeech {
        check(permitted)
        starts++
        active = true
        var completed = false
        try {
            onFrame(1, 0.55f)
            released.await()
            currentCoroutineContext().ensureActive()
            completed = true
            return RecordedSpeech(syntheticPcm16(1.0), atLimit = false)
        } finally {
            active = false
            releasedCount++
            if (!completed) cancelledCount++
        }
    }
}

private suspend fun waitState(timeoutMs: Long = 15_000, predicate: () -> Boolean) {
    withTimeout(timeoutMs) {
        while (!predicate()) delay(15)
    }
}

internal suspend fun replayDictation(
    worker: String,
    directory: String,
    bundle: String
): String = coroutineScope {
    val guard: (String) -> Unit = { check(it.startsWith("$DICTATION_LOOPBACK/")) { "non-local request $it" } }
    check(replayRequestGuard.compareAndSet(null, guard))
    try {
        ArkDatabase(directory, bundle, "dictation-replay.db").use { db ->
            val models = HarmonyModelStore(db, "replay.dictation.ai")
            val asr = HarmonyAsrStore(db, models, "replay.dictation.asr")
            models.clearAllProviders()
            asr.clearAllProviders()
            models.writeRawSetting(KEY_DICTATION_CONSENT, "")

            check(models.saveProvider(HarmonyProviderInput(
                id = "dictation-ai", name = "守卫模型", presetId = "custom",
                baseUrl = "$DICTATION_AI_ORIGIN/v1", protocol = "openai",
                models = listOf("guard-model"), activeModel = "guard-model",
                enabled = true, requiresKey = false
            )))
            check(asr.saveProvider(HarmonyAsrInput(
                id = "dictation-first", name = "第一识别", presetId = "custom",
                type = "openai-transcriptions", baseUrl = "$DICTATION_FIRST_ORIGIN/v1",
                model = "whisper-1", replacementKey = "dictation-key-first"
            )))
            check(asr.saveProvider(HarmonyAsrInput(
                id = "dictation-second", name = "第二识别", presetId = "custom",
                type = "openai-transcriptions", baseUrl = "$DICTATION_SECOND_ORIGIN/v1",
                model = "whisper-1", replacementKey = "dictation-key-second"
            )))
            check(asr.setActiveProvider("dictation-first"))

            val quote = ChatQuoteAttachment("保留引用正文", startSec = 1.0, endSec = 3.0)
            val attachment = ChatTextAttachment("att-1", "笔记.txt", "text/plain", 6L, "附件正文")
            val initialDraft = ChatComposerDraft("", quote = quote, attachments = listOf(attachment))
            val thread = HarmonyChatThread(HarmonyThreadId(null, "dictation-thread"), this, emptyList())
            thread.draft.value = initialDraft

            val mic = ReplayDictationMicrophone()
            var speechStopSignals = 0
            val foreground = MutableStateFlow(true)
            val service = HarmonyDictationService(asr, models, worker, dictationRoutes)
            val host = HarmonyDictationHost(service, mic) { speechStopSignals++ }
            val voice = ChatDictation(
                scope = this,
                host = host,
                currentText = { thread.draft.value.text },
                insert = { text -> thread.draft.update { it.copy(text = text) } }
            )
            val backgroundWatcher = launch {
                foreground.collect { isForeground ->
                    if (!isForeground && voice.state !is DictationState.Permission) voice.cancel()
                }
            }
            try {
                // 1. 首次使用必须确认服务，取消确认不申请权限、不录音、不上传。
                voice.start(byTap = false) {}
                waitState { voice.state is DictationState.Consent }
                val firstConsent = (voice.state as DictationState.Consent).platform
                check(!firstConsent.confirmed && mic.starts == 0)
                voice.cancel()
                check(voice.state == DictationState.Text && mic.starts == 0)

                // 2. 同意服务后申请权限；拒绝权限时释放流程、不录音、不上传。
                voice.start(byTap = false) {}
                waitState { voice.state is DictationState.Consent }
                voice.confirm()
                waitState { voice.state == DictationState.Permission }
                val denied = mic.requestPermission()
                check(!denied)
                host.updatePermission(false)
                voice.permissionResult(false)
                check(voice.state == DictationState.Text && voice.warning?.contains("麦克风权限") == true && mic.starts == 0)

                // 3. 授予权限并验证按住录音上滑取消：释放未提交录音，不上传，草稿不变。
                mic.grantOnRequest = true
                voice.start(byTap = false) {}
                waitState { voice.state == DictationState.Permission }
                check(mic.requestPermission())
                host.updatePermission(true)
                voice.permissionResult(true)
                check(voice.state == DictationState.Text && voice.promptAgain)

                voice.start(byTap = false) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                voice.release(discard = true)
                waitState { !mic.active && voice.state == DictationState.Text }
                check(mic.cancelledCount == 1 && thread.draft.value == initialDraft)

                // 4. 点击录音中取消：释放未提交录音，不上传。
                voice.start(byTap = true) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                voice.cancel()
                waitState { !mic.active && voice.state == DictationState.Text }
                check(mic.cancelledCount == 2 && thread.draft.value == initialDraft)

                // 5. 切后台时取消：释放未提交录音，不上传。
                voice.start(byTap = true) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                foreground.value = false
                waitState { !mic.active && voice.state == DictationState.Text }
                check(mic.cancelledCount == 3 && thread.draft.value == initialDraft)
                foreground.value = true

                // 6. 退出对话/组件销毁时取消：释放未提交录音，不上传。
                val exitVoice = ChatDictation(
                    scope = this,
                    host = host,
                    currentText = { thread.draft.value.text },
                    insert = { text -> thread.draft.update { it.copy(text = text) } }
                )
                exitVoice.start(byTap = true) {}
                waitState { exitVoice.state is DictationState.Recording && mic.active }
                exitVoice.cancel()
                waitState { !mic.active && exitVoice.state == DictationState.Text }
                check(mic.cancelledCount == 4 && thread.draft.value == initialDraft)

                // 7. 录音期间服务变更：拦截上传，绝不上传给未授权或已更换的服务。
                voice.start(byTap = false) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                check(asr.setActiveProvider("dictation-second"))
                voice.release(discard = false)
                waitState { voice.state is DictationState.Review }
                val review = voice.state as DictationState.Review
                check(review.error?.contains("已变更") == true && thread.draft.value == initialDraft)
                voice.cancel()
                check(asr.setActiveProvider("dictation-first"))

                // 8. 正常按住录音完成：仅上传到当前授权服务，结果仅回填草稿（保留引用与附件），不自动发送给模型。
                voice.start(byTap = false) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                voice.release(discard = false)
                waitState { voice.state == DictationState.Text && thread.draft.value.text == "第一服务听写结果" }
                check(thread.draft.value.quote == quote && thread.draft.value.attachments == listOf(attachment))
                check(thread.state.value.turns.isEmpty() && thread.state.value.requestId == null)

                // 9. 并发独立性：视频解码与 TTS 均处于挂起态时，听写无需等待二者完成即可独立完成并回填草稿。
                thread.draft.value = initialDraft
                val blockedDecode = CompletableDeferred<Unit>()
                val blockedTts = CompletableDeferred<Unit>()
                val decodeJob = launch(Dispatchers.Default) { blockedDecode.await() }
                val ttsJob = launch(Dispatchers.Default) { blockedTts.await() }
                val stopsBefore = speechStopSignals
                try {
                    voice.start(byTap = true) {}
                    waitState { voice.state is DictationState.Recording && mic.active }
                    check(speechStopSignals == stopsBefore + 1)
                    voice.release(discard = false)
                    waitState { voice.state == DictationState.Text && thread.draft.value.text == "第一服务听写结果" }
                    check(decodeJob.isActive && ttsJob.isActive && !blockedDecode.isCompleted && !blockedTts.isCompleted)
                } finally {
                    blockedDecode.complete(Unit)
                    blockedTts.complete(Unit)
                    decodeJob.join()
                    ttsJob.join()
                }

                // 10. 切换识别服务后必须重新确认，确认后仅使用新授权服务回填草稿。
                thread.draft.value = initialDraft
                check(asr.setActiveProvider("dictation-second"))
                voice.start(byTap = true) {}
                waitState { voice.state is DictationState.Consent }
                val secondConsent = (voice.state as DictationState.Consent).platform
                check(!secondConsent.confirmed && secondConsent.key != firstConsent.key)
                voice.confirm()
                waitState { voice.state == DictationState.Text && voice.promptAgain }
                voice.start(byTap = true) {}
                waitState { voice.state is DictationState.Recording && mic.active }
                voice.release(discard = false)
                waitState { voice.state == DictationState.Text && thread.draft.value.text == "第二服务听写结果" }
                check(thread.draft.value.quote == quote && thread.draft.value.attachments == listOf(attachment))
                check(thread.state.value.turns.isEmpty() && mic.starts == mic.releasedCount)

                // 清理回放配置。
                asr.clearAllProviders()
                models.clearAllProviders()
                models.writeRawSetting(KEY_DICTATION_CONSENT, "")
                "ok verify consent=2 denied=1 cancelled=${mic.cancelledCount} bg=1 exit=1 changed=1 concurrent=1 draft_only=1"
            } finally {
                voice.cancel()
                backgroundWatcher.cancel()
                thread.release()
            }
        }
    } finally {
        replayRequestGuard.compareAndSet(guard, null)
    }
}
