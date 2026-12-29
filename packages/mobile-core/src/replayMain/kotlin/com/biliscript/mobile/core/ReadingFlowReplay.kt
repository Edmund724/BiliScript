package com.biliscript.mobile.core

import com.biliscript.mobile.reader.ActiveSessionTask
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.ReadingClip
import com.biliscript.mobile.reader.ReadingFlow
import com.biliscript.mobile.reader.ReadingFlowHost
import com.biliscript.mobile.reader.ReadingSession
import com.biliscript.mobile.reader.ReadingSubtitleUnavailable
import com.biliscript.mobile.reader.ReadingVisitRequest
import com.biliscript.mobile.reader.TrackPositionTracker
import com.biliscript.mobile.reader.TrackSnapshot
import com.biliscript.mobile.reader.TranslationCacheStore
import com.biliscript.mobile.reader.TranslationCue
import com.biliscript.mobile.reader.TranslationProfile
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.sha256Hex
import com.biliscript.mobile.reader.shouldAutoTranscribe
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.put

private class ReplayArchive : VideoArchive {
    val visitedClips = mutableListOf<String>()
    val selectCalls = mutableListOf<Triple<String, String, Double>>()
    private val positions = mutableMapOf<String, LinkedHashMap<String, Double>>()
    val translations = mutableMapOf<Triple<String, String, String>, String>()
    val transcriptions = mutableMapOf<String, String>()
    val chunks = mutableMapOf<String, Pair<String, String>>()
    val chatAssets = mutableMapOf<String, String>()
    override var videos: List<LibraryItem> = emptyList()
    override var error: String? = null

    fun seedPositions(clip: String, vararg entries: Pair<String, Double>) {
        val map = LinkedHashMap<String, Double>()
        for ((track, seconds) in entries) map[track] = seconds
        positions[clip] = map
    }

    override fun visit(clip: String, title: String, author: String, url: String, coverUrl: String): String {
        visitedClips += clip
        val rows = positions[clip].orEmpty().entries.toList().asReversed()
        return buildJsonArray {
            for ((track, seconds) in rows) {
                addJsonObject {
                    put("track", track)
                    put("seconds", seconds)
                }
            }
        }.toString()
    }

    override fun select(clip: String, track: String, seconds: Double) {
        selectCalls += Triple(clip, track, seconds)
        val map = positions.getOrPut(clip) { LinkedHashMap() }
        map.remove(track)
        map[track] = seconds
    }

    override fun read(clip: String, track: String): String? = null
    override fun readOverview(clip: String, track: String, revision: String): String? = null
    override fun cacheOverview(clip: String, track: String, revision: String, data: String): Boolean = true
    override fun save(clip: String, track: String, data: String, preview: String, conversationChanged: Boolean): Boolean = true

    override fun readTranslation(clip: String, track: String, target: String): String? =
        translations[Triple(clip, track, target)]

    override fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean {
        translations[Triple(clip, track, target)] = data
        return true
    }

    override fun readChunks(clip: String): List<String> =
        chunks.values.filter { it.first == clip }.map { it.second }

    override fun saveChunk(clip: String, key: String, data: String) {
        chunks[key] = clip to data
    }

    override fun removeChunk(key: String) {
        chunks.remove(key)
    }

    override fun chatAssetKeys(): String =
        JsonArray(chatAssets.keys.sorted().map(::JsonPrimitive)).toString()

    override fun readChatAsset(key: String): String? = chatAssets[key]
    override fun writeChatAssets(rows: String): Boolean = true
    override fun removeChatAssets(keys: String): Boolean = true

    override fun prepareChatTranscription(
        clip: String,
        title: String,
        author: String,
        url: String,
        coverUrl: String
    ): Boolean = true

    override fun readTranscription(clip: String): String? = transcriptions[clip]

    override fun cacheTranscription(clip: String, data: String) {
        transcriptions[clip] = data
    }

    override fun refresh() {}
    override fun toggleFavorite(clip: String) {}
    override fun hideRecent(clip: String) {}
    override fun deleteVideo(clip: String) {}
}

private data class ReplayClip(
    override val clipKey: String,
    override val title: String,
    override val author: String,
    override val url: String,
    override val coverUrl: String,
    override val pageIndex: Int,
    override val pages: List<VideoPageItem>,
    override val tracks: List<TrackSnapshot>
) : ReadingClip {
    override fun summaryText(): String = "summary:$clipKey"
}

private class ReplayActiveTask(
    override val identity: Any = Any()
) : ActiveSessionTask {
    var stopped = false
        private set
    private val finished = CompletableDeferred<Unit>()
    val active: Boolean get() = !finished.isCompleted

    override fun stop() {
        stopped = true
        finished.complete(Unit)
    }

    fun completeNaturally() {
        finished.complete(Unit)
    }

    override suspend fun join() {
        finished.await()
    }
}

private class FlowReplaySession(
    override val link: String?,
    private val permit: Any?,
    private val loader: suspend (readCached: suspend (String) -> String?) -> ReadingClip
) : ReadingSession {
    override var clipKey: String = link.orEmpty()
        private set
    override val sample: Boolean = false
    override var entered: Boolean = false
        private set
    override var video: ReadingClip? = null
        private set
    override var transcriptionData: String? = null
    var closed: Boolean = false
        private set
    var draft: String = ""
    val queue = mutableListOf<String>()
    var task: ReplayActiveTask? = null
    var lastTracker: TrackPositionTracker? = null

    override fun matches(target: String?, permit: Any?): Boolean =
        this.permit === permit && (link == target || link != null && target != null && video?.url == target)

    override fun reloadServices() {}
    override fun stopIfRecognitionChanged() {}

    override suspend fun prepare(readCachedTranscript: suspend (String) -> String?): ReadingClip {
        video?.let { return it }
        val loaded = loader(readCachedTranscript)
        clipKey = loaded.clipKey
        video = loaded
        return loaded
    }

    override fun enter(clip: ReadingClip, tracker: TrackPositionTracker, visit: ReadingVisitRequest?) {
        entered = true
        lastTracker = tracker
    }

    override fun activeTask(): ActiveSessionTask? = task?.takeIf { it.active }

    override fun stop() {
        task?.stop()
    }

    override fun close() {
        closed = true
    }
}

private class ReplayHost(
    override val archive: VideoArchive?,
    private val sessionFactory: (String?, Any?) -> FlowReplaySession
) : ReadingFlowHost {
    var permit: Any? = null
    var recognitionReady: Boolean = false
    var autoTranscribeCount: Int = 0
    val shared = mutableListOf<String>()
    val copied = mutableListOf<String>()
    val createdSessions = mutableListOf<FlowReplaySession>()

    override fun normalizeLink(input: String): String? =
        input.trim().takeIf { it.startsWith("https://") || it.startsWith("BV") }

    override fun currentPermit(link: String?): Any? = permit
    override fun defaultOpenMode(): VideoOpenMode = VideoOpenMode.READER
    override fun hasRecognitionService(): Boolean = recognitionReady

    override fun createSession(link: String?, permit: Any?): ReadingSession =
        sessionFactory(link, permit).also { createdSessions += it }

    override fun copySummary(text: String) {
        copied += text
    }

    override fun shareSummary(text: String) {
        shared += text
    }

    override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) {
        autoTranscribeCount++
    }
}

private fun samplePages() = listOf(
    VideoPageItem(title = "P1 导论", input = "https://www.bilibili.com/video/BV1replay0001?p=1", pageIndex = 1),
    VideoPageItem(title = "P2 实战", input = "https://www.bilibili.com/video/BV1replay0001?p=2", pageIndex = 2),
    VideoPageItem(title = "P3 总结", input = "https://www.bilibili.com/video/BV1replay0001?p=3", pageIndex = 3)
)

private fun sampleTracks() = listOf(
    TrackSnapshot("zh", listOf(0.0, 5.0, 12.5, 24.0)),
    TrackSnapshot("en", listOf(0.0, 6.0, 14.0))
)

private fun sampleClip(pageIndex: Int): ReplayClip {
    val pages = samplePages()
    val page = pages[pageIndex - 1]
    return ReplayClip(
        clipKey = "BV1replay0001:p$pageIndex",
        title = page.title,
        author = "UP",
        url = page.input,
        coverUrl = "https://example.invalid/cover.jpg",
        pageIndex = pageIndex,
        pages = pages,
        tracks = sampleTracks()
    )
}

private fun verifySha256Vectors() {
    check("".encodeToByteArray().sha256Hex() ==
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    check("abc".encodeToByteArray().sha256Hex() ==
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    check("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".encodeToByteArray().sha256Hex() ==
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
    check("a".repeat(64).encodeToByteArray().sha256Hex() ==
        "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb")
}

private suspend fun verifyMainVsShareExtension(scope: CoroutineScope) {
    val archive = ReplayArchive()
    archive.seedPositions("BV1replay0001:p1", "zh" to 5.0, "en" to 14.0)
    archive.transcriptions["BV1replay0001:p1"] = "cached-asr"

    var readCachedHit: String? = null
    val mainHost = ReplayHost(archive) { link, permit ->
        FlowReplaySession(link, permit) { readCached ->
            readCachedHit = readCached("BV1replay0001:p1")
            sampleClip(1)
        }
    }
    val mainFlow = ReadingFlow(mainHost, scope)
    mainFlow.open("https://www.bilibili.com/video/BV1replay0001?p=1", VideoOpenMode.READER)?.join()
    check(mainFlow.state.value.reading)
    check(readCachedHit == "cached-asr")
    check(archive.visitedClips == listOf("BV1replay0001:p1"))
    check(mainFlow.state.value.activeTrack == "en")
    check(mainFlow.state.value.selectedCueIndex == 2)
    mainFlow.back()
    check(!mainFlow.state.value.reading && mainFlow.state.value.session != null)
    mainFlow.resume()
    check(mainFlow.state.value.reading)
    mainFlow.close()

    val shareHost = ReplayHost(archive = null) { link, permit ->
        FlowReplaySession(link, permit) { readCached ->
            check(readCached("BV1replay0001:p1") == null)
            sampleClip(1)
        }
    }
    val shareFlow = ReadingFlow(shareHost, scope)
    shareFlow.open("https://www.bilibili.com/video/BV1replay0001?p=1", VideoOpenMode.READER)?.join()
    check(shareFlow.state.value.reading)
    check(shareFlow.state.value.activeTrack == "zh")
    check(shareFlow.state.value.selectedCueIndex == 0)
    shareFlow.selectCue(2)
    shareFlow.selectTrack("en")
    shareFlow.selectCue(1)
    shareFlow.selectTrack("zh")
    check(shareFlow.state.value.selectedCueIndex == 2)
    shareFlow.selectTrack("en")
    check(shareFlow.state.value.selectedCueIndex == 1)
    shareFlow.back()
    check(!shareFlow.state.value.reading && shareFlow.state.value.session == null)
    check(shareHost.createdSessions.single().closed)
}

private suspend fun verifyPartSwitchFailureAndCancel(scope: CoroutineScope) {
    val archive = ReplayArchive()
    val pages = samplePages()
    var mode = "ok"
    val waitingStarted = CompletableDeferred<Unit>()

    val host = ReplayHost(archive) { link, permit ->
        FlowReplaySession(link, permit) {
            when {
                link == pages[0].input -> sampleClip(1)
                mode == "fail" -> throw IllegalStateException("network-down")
                mode == "hang" -> {
                    waitingStarted.complete(Unit)
                    awaitCancellation()
                }
                link == pages[1].input -> sampleClip(2)
                else -> sampleClip(3)
            }
        }
    }
    val flow = ReadingFlow(host, scope)
    flow.open(pages[0].input, VideoOpenMode.READER)?.join()
    val p1 = flow.state.value.session as FlowReplaySession
    val activeReply = ReplayActiveTask()
    p1.task = activeReply
    p1.draft = "留在 P1 的草稿"
    p1.queue += "排队的追问"

    mode = "fail"
    val failed = runCatching { flow.selectPage(pages[1]) }.exceptionOrNull()
    check(failed?.message == "network-down")
    check(flow.state.value.session === p1 && flow.state.value.reading)
    check(!p1.closed && !activeReply.stopped && p1.draft == "留在 P1 的草稿" && p1.queue == listOf("排队的追问"))
    check(host.createdSessions.last().closed)

    mode = "hang"
    val cancelJob = scope.launch { flow.selectPage(pages[1]) }
    waitingStarted.await()
    cancelJob.cancel()
    cancelJob.join()
    check(flow.state.value.session === p1 && flow.state.value.reading)
    check(!p1.closed && !activeReply.stopped && p1.queue == listOf("排队的追问"))
    check(host.createdSessions.last().closed)

    mode = "ok"
    val declineJob = scope.launch { flow.selectPage(pages[1]) }
    while (!flow.state.value.confirmingSwitch) yield()
    flow.dismissSwitch()
    declineJob.join()
    check(flow.state.value.session === p1 && !activeReply.stopped && !p1.closed)
    check(host.createdSessions.last().closed)

    val staleJob = scope.launch { flow.selectPage(pages[1]) }
    while (!flow.state.value.confirmingSwitch) yield()
    val queuedReply = ReplayActiveTask()
    activeReply.completeNaturally()
    p1.task = queuedReply
    flow.confirmSwitch()
    staleJob.join()
    check(flow.state.value.session === p1 && !queuedReply.stopped && !p1.closed)

    val shareJob = flow.open(pages[2].input, VideoOpenMode.SHARE)
    shareJob?.join()
    check(host.shared == listOf("summary:BV1replay0001:p3"))
    check(flow.state.value.session === p1 && !queuedReply.stopped && !p1.closed)

    val confirmJob = scope.launch { flow.selectPage(pages[1]) }
    while (!flow.state.value.confirmingSwitch) yield()
    flow.confirmSwitch()
    confirmJob.join()
    check(queuedReply.stopped && p1.closed)
    check(flow.state.value.activeClip?.clipKey == "BV1replay0001:p2")
    check(flow.state.value.reading)
    flow.close()
}

private suspend fun verifyTrackPositionRestore(scope: CoroutineScope) {
    val archive = ReplayArchive()
    val host = ReplayHost(archive) { link, permit ->
        FlowReplaySession(link, permit) { sampleClip(1) }
    }
    val first = ReadingFlow(host, scope)
    first.open(samplePages()[0].input, VideoOpenMode.READER)?.join()
    check(first.state.value.activeTrack == "zh" && first.state.value.selectedCueIndex == 0)
    first.selectCue(2)
    first.selectTrack("en")
    check(first.state.value.activeTrack == "en" && first.state.value.selectedCueIndex == 0)
    first.selectCue(1)
    first.back()
    check(!first.state.value.reading && first.state.value.session != null)
    first.resume(null)
    check(first.state.value.reading)
    check(first.state.value.activeTrack == "en")
    check(first.state.value.selectedCueIndex == 1)
    first.selectTrack("zh")
    check(first.state.value.activeTrack == "zh" && first.state.value.selectedCueIndex == 2)
    first.selectTrack("en")
    check(first.state.value.activeTrack == "en" && first.state.value.selectedCueIndex == 1)
    first.selectTrack("zh")
    first.close()

    val reopened = ReadingFlow(host, scope)
    reopened.open(samplePages()[0].input, VideoOpenMode.READER)?.join()
    check(reopened.state.value.activeTrack == "zh")
    check(reopened.state.value.selectedCueIndex == 2)
    reopened.selectTrack("en")
    check(reopened.state.value.activeTrack == "en")
    check(reopened.state.value.selectedCueIndex == 1)
    reopened.back()
    check(!reopened.state.value.reading && reopened.state.value.session != null)
    reopened.resume(null)
    check(reopened.state.value.reading)
    check(reopened.state.value.activeTrack == "en")
    check(reopened.state.value.selectedCueIndex == 1)
    reopened.close()
}

private suspend fun verifyTranslationCache() {
    val archive = ReplayArchive()
    val store = TranslationCacheStore(archive, "BV1replay0001:p1")
    val cues = listOf(
        TranslationCue(0.0, 2.5, "测试📚"),
        TranslationCue(2.5, 4.0, "结束")
    )
    val translated = listOf("Check 📚", "End")
    val profileA = TranslationProfile(
        model = "gpt-4.1-mini",
        providerId = "provider-1",
        presetId = "openai",
        protocol = "openai",
        baseUrl = "https://api.example.invalid/v1"
    )
    check(store.saveLines("zh", cues, "en", translated, profileA))
    val raw = archive.translations.values.single()
    check(!raw.contains("api.example.invalid") && !raw.contains("测试"))

    val rotatedKeySameProfile = TranslationProfile(
        model = "gpt-4.1-mini",
        providerId = "provider-1",
        presetId = "openai",
        protocol = "openai",
        baseUrl = "https://api.example.invalid/v1"
    )
    val restored = TranslationCacheStore(archive, "BV1replay0001:p1")
    check(restored.readLines("zh", cues, "en", rotatedKeySameProfile) == translated)
    check(restored.readLines("zh", cues, "ja", profileA) == null)
    check(restored.readLines("en", cues, "en", profileA) == null)
    check(restored.readLines("zh", listOf(TranslationCue(0.0, 2.5, "改文"), cues[1]), "en", profileA) == null)
    check(restored.readLines("zh", listOf(TranslationCue(0.0, 2.0, "测试📚"), cues[1]), "en", profileA) == null)
    check(restored.readLines("zh", cues, "en", TranslationProfile(
        model = "gpt-4.1",
        providerId = "provider-1",
        presetId = "openai",
        protocol = "openai",
        baseUrl = "https://api.example.invalid/v1"
    )) == null)
    check(restored.readLines("zh", cues, "en", TranslationProfile(
        model = "gpt-4.1-mini",
        providerId = "provider-1",
        presetId = "openai",
        protocol = "anthropic",
        baseUrl = "https://api.example.invalid/v1"
    )) == null)
    archive.translations[Triple("BV1replay0001:p1", "zh", "en")] = "broken"
    check(restored.readLines("zh", cues, "en", profileA) == null)

    val shareStore = TranslationCacheStore(archive = null, clip = "BV1replay0001:p1")
    check(!shareStore.saveLines("zh", cues, "en", translated, profileA))
    check(shareStore.readLines("zh", cues, "en", profileA) == null)
}

private suspend fun verifyAutoTranscriptionPolicy(scope: CoroutineScope) {
    suspend fun runCase(
        archive: VideoArchive?,
        hasService: Boolean,
        loggedIn: Boolean,
        failure: ReadingSubtitleUnavailable
    ): Pair<Int, Boolean> {
        val host = ReplayHost(archive) { link, permit ->
            FlowReplaySession(link, permit) { throw failure }
        }.apply {
            recognitionReady = hasService
            permit = if (loggedIn) Any() else null
        }
        val flow = ReadingFlow(host, scope)
        flow.open(samplePages()[0].input, VideoOpenMode.READER)?.join()
        val hasPending = flow.state.value.pending != null
        flow.close()
        return host.autoTranscribeCount to hasPending
    }

    val archive = ReplayArchive()
    val eligible = ReadingSubtitleUnavailable("暂无字幕", asrEligible = true, reason = "no-subtitles", fetchState = "empty")
    val loginRequired = ReadingSubtitleUnavailable("需要登录", asrEligible = true, reason = "bili-login-required", fetchState = "bili-login-required")
    val exclusive = ReadingSubtitleUnavailable("充电专属", asrEligible = false, reason = "upower-exclusive", fetchState = "empty")
    val fetchFailed = ReadingSubtitleUnavailable("请求失败", asrEligible = true, reason = "no-subtitles", fetchState = "error")

    check(runCase(archive, hasService = true, loggedIn = false, failure = eligible) == (1 to true))
    check(runCase(archive, hasService = true, loggedIn = false, failure = loginRequired) == (0 to true))
    check(runCase(archive, hasService = true, loggedIn = true, failure = loginRequired) == (0 to true))
    check(runCase(archive, hasService = true, loggedIn = false, failure = exclusive) == (0 to true))
    check(runCase(archive, hasService = true, loggedIn = false, failure = fetchFailed) == (0 to true))
    check(runCase(archive, hasService = false, loggedIn = false, failure = eligible) == (0 to true))
    check(runCase(archive = null, hasService = true, loggedIn = false, failure = eligible) == (0 to false))

    check(shouldAutoTranscribe(offerRecognition = true, showLoginAction = false, hasRecognitionService = true))
    check(!shouldAutoTranscribe(offerRecognition = true, showLoginAction = true, hasRecognitionService = true))
    check(!shouldAutoTranscribe(offerRecognition = false, showLoginAction = false, hasRecognitionService = true))
    check(!shouldAutoTranscribe(offerRecognition = true, showLoginAction = false, hasRecognitionService = false))
}

internal suspend fun verifyReadingFlowReplay(): String {
    verifySha256Vectors()
    val scope = CoroutineScope(SupervisorJob())
    try {
        verifyMainVsShareExtension(scope)
        verifyPartSwitchFailureAndCancel(scope)
        verifyTrackPositionRestore(scope)
        verifyTranslationCache()
        verifyAutoTranscriptionPolicy(scope)
    } finally {
        scope.cancel()
    }
    return "sha256=ok main_vs_share=ok part_switch=ok track_positions=ok translation_cache=ok auto_asr=ok"
}
