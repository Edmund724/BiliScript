@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.BILI_API_ORIGIN
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import kotlin.uuid.Uuid
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*

private const val LOOPBACK = "http://127.0.0.1:19284"
private const val CLIP = "bilibili|BV1mAam6tEL8|42393338875"
private const val SHORT_CLIP = "bilibili|BV1mAam6tEL8|42393338874"
private const val LINK = "https://www.bilibili.com/video/BV1mAam6tEL8"
private const val ASR_ORIGIN = "https://speech.replay.test"

private class TranscriptionReplayHost(
    val segments: COpaquePointer,
    val worker: String,
    val vm: ReaderVm,
    val scope: CoroutineScope,
    override val archive: ArkVideoArchive,
    val models: HarmonyModelStore,
    val asr: HarmonyAsrStore
) : ReadingFlowHost {
    private var name = ""
    private var permit: HarmonyBiliPermit? = null
    override fun normalizeLink(input: String) = input
    override fun currentPermit(link: String?) = permit?.asSession(HarmonyBiliAccess.VIDEO)
    override fun defaultOpenMode() = VideoOpenMode.READER
    override fun hasRecognitionService() = false
    override fun copySummary(text: String) = error("unexpected copy")
    override fun shareSummary(text: String) = error("unexpected share")
    override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) = error("unexpected ASR")

    override fun createSession(link: String?, permit: Any?) = PublicReadingSession(
        link = checkNotNull(link), vm = vm, segments = segments, fixture = false,
        scope = scope, archive = archive, workerSource = worker, biliSession = permit as? HarmonyBiliRequestSession,
        loopbackRoutes = mapOf(
            BILI_API_ORIGIN to "$LOOPBACK/$name",
            ASR_ORIGIN to "$LOOPBACK/$name",
            "https://audio.bilivideo.com" to "$LOOPBACK/$name"
        )
    )

    fun addProvider(id: String) {
        check(asr.saveProvider(HarmonyAsrInput(
            id = id, name = id, presetId = "custom", type = "openai-transcriptions",
            baseUrl = "$ASR_ORIGIN/v1", model = "whisper-1", replacementKey = Uuid.random().toString()
        )))
    }

    suspend fun expiredPlayback() {
        name = "expired"
        val credentials = checkNotNull(HarmonyBiliCredentials.login(mapOf(
            "SESSDATA" to Uuid.random().toString(),
            "DedeUserID" to "10001",
            "bili_jct" to Uuid.random().toString()
        )))
        val active = HarmonyBiliPermit(credentials) {}
        permit = active
        val flow = ReadingFlow(this, scope)
        try {
            checkNotNull(flow.open("$LINK?p=2", VideoOpenMode.READER)).join()
            checkNotNull(flow.startHarmonyTranscription(asr, models) {}).join()
            if (active.suspension != HarmonyBiliSuspension.EXPIRED) throw AudioReplayFailure("expired permit")
            if (flow.state.value.error != HarmonyBiliSuspension.EXPIRED.message) throw AudioReplayFailure("expired notice")
            if (flow.state.value.reading || archive.readChunks(CLIP).isNotEmpty()) throw AudioReplayFailure("expired data")
        } finally {
            flow.close()
            permit = null
        }
    }

    suspend fun attempt(label: String, stopAfterPreview: Boolean): Int {
        name = label
        val flow = ReadingFlow(this, scope)
        try {
            val part = if (name == "short") 1 else 2
            val key = if (part == 1) SHORT_CLIP else CLIP
            checkNotNull(flow.open("$LINK?p=$part", VideoOpenMode.READER)).join()
            if (name == "restore") {
                val restored = flow.state.value.activeClip as PublicVideo
                check(restored.clipKey == key && restored.track("asr").cues.isNotEmpty())
                check(!flow.canTranscribe)
                return 0
            }
            if (!flow.canTranscribe || flow.state.value.session?.clipKey != key) throw AudioReplayFailure("$name no ASR action")
            var previewSeen = false
            var reused = false
            var completed = 0
            val job = flow.startHarmonyTranscription(asr, models) { state ->
                val frame = state.frame
                if (state.running && frame != null && !frame.preview?.flattenedCues.isNullOrEmpty()) {
                    previewSeen = true
                    completed = frame.completed
                    if (frame.message.contains("已复用 1 片")) reused = true
                    if (stopAfterPreview) flow.cancel()
                }
            }
            (job ?: throw AudioReplayFailure("$name start")).join()
            if (!previewSeen) throw AudioReplayFailure("$name missing preview")
            if (stopAfterPreview) {
                check(flow.canTranscribe && !flow.state.value.reading && archive.readTranscription(key) == null)
                if (completed != 1 || reused) throw AudioReplayFailure("$name stopped completed=$completed reused=$reused")
            } else {
                if (!flow.state.value.reading || flow.state.value.activeTrack != "asr") throw AudioReplayFailure("$name no transcript")
                check(archive.readTranscription(key) != null && archive.readChunks(key).isEmpty())
                if (reused != (name == "resume")) throw AudioReplayFailure("$name reuse mismatch")
            }
            return completed
        } finally {
            flow.close()
        }
    }
}

internal suspend fun replayTranscription(
    segments: COpaquePointer, worker: String, directory: String, bundle: String, phase: String
): String = coroutineScope {
    val guard: (String) -> Unit = { check(it.startsWith("$LOOPBACK/")) { "non-local request" } }
    check(replayRequestGuard.compareAndSet(null, guard))
    try {
        ArkDatabase(directory, bundle, "transcription-replay.db").use { db ->
            val archive = ArkVideoArchive(db)
            val models = HarmonyModelStore(db, "replay.transcription.ai")
            val asr = HarmonyAsrStore(db, models, "replay.transcription.asr")
            ReaderVm().use { vm ->
                val host = TranscriptionReplayHost(segments, worker, vm, this, archive, models, asr)
                when (phase) {
                    "seed" -> {
                        archive.deleteVideo(CLIP)
                        archive.deleteVideo(SHORT_CLIP)
                        asr.clearAllProviders()
                        host.addProvider("first")
                        host.addProvider("second")
                        check(asr.setActiveProvider("first"))
                        val metrics = replayAudio()
                        check(host.attempt("short", false) == 1)
                        host.expiredPlayback()
                        host.attempt("seed", true)
                        check(archive.readChunks(CLIP).size == 1)
                        db.insert("chunks", "clip" to CLIP, "id" to "expired", "body" to "{}", "updated" to "0")
                        check(archive.readChunks(CLIP).size == 2)
                        "ok seed $metrics stopped=1 preview=1 saved=1 revoked=1"
                    }
                    "verify" -> {
                        check(archive.readTranscription(SHORT_CLIP) != null && archive.readChunks(CLIP).size == 1)
                        check(asr.setActiveProvider("second"))
                        host.attempt("service", true)
                        check(archive.readChunks(CLIP).size == 2)
                        check(asr.setActiveProvider("first"))
                        host.attempt("audio", true)
                        check(archive.readChunks(CLIP).size == 3)
                        val completed = host.attempt("resume", false)
                        check(completed > 1)
                        host.attempt("restore", false)
                        asr.clearAllProviders()
                        archive.deleteVideo(CLIP)
                        archive.deleteVideo(SHORT_CLIP)
                        "ok verify resumed=1 completed=$completed reused=1 service_isolated=1 audio_isolated=1 expired=1 restored=1"
                    }
                    else -> error("transcription phase")
                }
            }
        }
    } finally {
        replayRequestGuard.compareAndSet(guard, null)
    }
}
