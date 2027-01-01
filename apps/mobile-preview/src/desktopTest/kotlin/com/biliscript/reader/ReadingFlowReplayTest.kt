package com.biliscript.reader

import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.core.verifyReadingFlowReplay
import com.biliscript.mobile.reader.ActiveSessionTask
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.PartSearchRequest
import com.biliscript.mobile.reader.PartSearchTarget
import com.biliscript.mobile.reader.ReadingClip
import com.biliscript.mobile.reader.ReadingFlow
import com.biliscript.mobile.reader.ReadingFlowHost
import com.biliscript.mobile.reader.ReadingSession
import com.biliscript.mobile.reader.ReadingSubtitleUnavailable
import com.biliscript.mobile.reader.ReadingVisitRequest
import com.biliscript.mobile.reader.TrackPositionTracker
import com.biliscript.mobile.reader.TrackSnapshot
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.shouldAutoTranscribe
import com.biliscript.mobile.settings.VideoOpenMode
import java.util.concurrent.Executors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

private class InMemoryVideoArchive : VideoArchive {
    val visitedClips = mutableListOf<String>()
    val selectCalls = mutableListOf<Triple<String, String, Double>>()
    private val positions = mutableMapOf<String, LinkedHashMap<String, Double>>()
    val notes = mutableMapOf<Pair<String, String>, String>()
    val overviews = mutableMapOf<Triple<String, String, String>, String>()
    val translations = mutableMapOf<Triple<String, String, String>, String>()
    val transcriptions = mutableMapOf<String, String>()
    val chunks = mutableMapOf<String, Pair<String, String>>()
    val chatAssets = mutableMapOf<String, String>()
    override var videos: List<LibraryItem> = emptyList()
    override var error: String? = null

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

    override fun read(clip: String, track: String): String? = notes[clip to track]

    override fun readOverview(clip: String, track: String, revision: String): String? =
        overviews[Triple(clip, track, revision)]

    override fun cacheOverview(clip: String, track: String, revision: String, data: String): Boolean {
        overviews[Triple(clip, track, revision)] = data
        return true
    }

    override fun save(
        clip: String,
        track: String,
        data: String,
        preview: String,
        conversationChanged: Boolean
    ): Boolean {
        notes[clip to track] = data
        return true
    }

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

private class QuickJsClip(val video: Video) : ReadingClip {
    override val clipKey: String get() = video.clipKey
    override val title: String get() = video.title
    override val author: String get() = video.author
    override val url: String get() = video.url
    override val coverUrl: String get() = video.coverUrl
    override val pageIndex: Int get() = video.pageIndex
    override val pages: List<VideoPageItem> get() = video.pages
    override val tracks: List<TrackSnapshot> by lazy {
        video.tracks.map { TrackSnapshot(it.code, it.cues.map(Cue::from)) }
    }
    override fun summaryText(): String = video.summaryText(video.tracks.first())
}

private class JobActiveTask(
    override val identity: Any,
    private val stopBlock: () -> Unit,
    private val job: Job
) : ActiveSessionTask {
    var stopped = false
        private set

    override fun stop() {
        stopped = true
        stopBlock()
    }

    override suspend fun join() {
        job.join()
    }
}

private class QuickJsFlowSession(
    override val link: String?,
    private val permit: Any?,
    private val archive: VideoArchive?,
    private val replay: Replay,
    private val sampleMode: Boolean = false,
    private val beforeOpen: (suspend () -> Unit)? = null
) : ReadingSession {
    private val dispatcher = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "BiliScript-ReadingFlowTest").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    private val source: ReaderSource = if (sampleMode) replay else {
        object : ReaderSource by replay {
            override val link: String get() = this@QuickJsFlowSession.link ?: replay.link
        }
    }
    val reader = CoreReader(dispatcher, source, ::installPlatform)
    var videoModel: Video? = null
        private set
    var reading: ReadingState? = null
        private set
    var closed = false
        private set
    private var disposed = false
    private var cachedClip: QuickJsClip? = null
    private var currentTask: JobActiveTask? = null

    override val clipKey: String get() = reader.clipKey
    override val sample: Boolean get() = false
    override val entered: Boolean get() = cachedClip != null && enteredFlag
    private var enteredFlag = false
    override val video: ReadingClip?
        get() = videoModel?.let { current ->
            cachedClip?.takeIf { it.video === current } ?: QuickJsClip(current).also { cachedClip = it }
        }
    override val transcriptionData: String? get() = reader.transcription

    override fun matches(target: String?, permit: Any?): Boolean =
        this.permit === permit && (link == target || link != null && target != null && videoModel?.url == target)

    override fun reloadServices() {}
    override fun stopIfRecognitionChanged() {}

    override suspend fun prepare(readCachedTranscript: suspend (String) -> String?): ReadingClip {
        videoModel?.let { return QuickJsClip(it).also { clip -> cachedClip = clip } }
        beforeOpen?.invoke()
        var unavailable: SubtitleUnavailable? = null
        val publicVideo = try {
            reader.open()
        } catch (e: SubtitleUnavailable) {
            if (!e.asrEligible) throw e
            unavailable = e
            null
        }
        val cached = readCachedTranscript(reader.clipKey)
        val restored = try {
            cached?.let { reader.restoreTranscription(it, publicVideo) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        val result = restored ?: publicVideo ?: throw checkNotNull(unavailable)
        videoModel = result
        return QuickJsClip(result).also { cachedClip = it }
    }

    override fun enter(clip: ReadingClip, tracker: TrackPositionTracker, visit: ReadingVisitRequest?) {
        val model = (clip as QuickJsClip).video
        enteredFlag = true
        if (archive != null && reading == null) {
            reading = ReadingState(archive, model, visit?.track, tracker)
            reader.translations = TranslationStore(archive, model.clipKey)
        }
    }

    fun startStreamingReply(scope: CoroutineScope, track: Transcript, question: String): JobActiveTask {
        replay.prepare(question, track, 0)
        val job = scope.launch {
            reader.ask(Turn(question), track, 0) {}
        }
        val task = JobActiveTask(job, { reader.stop(VideoTopic(reader.clipKey, track.code).id) }, job)
        currentTask = task
        return task
    }

    override fun activeTask(): ActiveSessionTask? =
        currentTask?.takeUnless { it.stopped }

    override fun stop() {
        reader.stop()
    }

    override fun close() {
        closed = true
        reader.stop()
    }

    suspend fun dispose() {
        if (disposed) return
        disposed = true
        try {
            reader.close()
        } finally {
            dispatcher.close()
        }
    }
}

private class QuickJsFlowHost(
    override val archive: VideoArchive?,
    private val openMode: VideoOpenMode = VideoOpenMode.READER,
    private val sessionFactory: (String?, Any?, VideoArchive?) -> QuickJsFlowSession
) : ReadingFlowHost {
    var permit: Any? = null
    var recognitionReady: Boolean = false
    var autoTranscribeCount: Int = 0
    val createdSessions = mutableListOf<QuickJsFlowSession>()

    override fun normalizeLink(input: String): String? =
        input.trim().takeIf { it.startsWith("https://") || it.startsWith("BV") }

    override fun currentPermit(link: String?): Any? = permit
    override fun defaultOpenMode(): VideoOpenMode = openMode
    override fun hasRecognitionService(): Boolean = recognitionReady

    override fun createSession(link: String?, permit: Any?): ReadingSession =
        sessionFactory(link, permit, archive).also { createdSessions += it }

    override fun copySummary(text: String) {}
    override fun shareSummary(text: String) {}

    override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) {
        autoTranscribeCount++
    }

    suspend fun disposeAll() {
        for (session in createdSessions) session.dispose()
    }
}

private fun sampleClipMetadata(): Pair<String, String> {
    val meta = asset("meta.json").asObject()
    val bvid = meta.string("sampleBvid")
    val cid = meta.string("sampleCid")
    return "https://www.bilibili.com/video/$bvid" to "$bvid:$cid"
}

private fun cachedAsrPayload(): String = """{
    "subtitleSource":"offscreen_asr",
    "selectedSubtitleId":"asr",
    "selectedSubtitleLang":"zh",
    "timestampsReliable":true,
    "subtitleOptions":[{"id":"asr","lan":"zh","label":"语音转写"}],
    "subtitleBody":[
        {"from":0.0,"to":4.5,"content":"本地转写第一句"},
        {"from":4.5,"to":9.0,"content":"本地转写第二句"}
    ]
}"""

internal fun twoPartViewFixture(url: String): String? {
    if ("/x/web-interface/view?" !in url) return null
    val meta = asset("meta.json").asObject()
    val cid = meta.string("sampleCid").toLong()
    return """{"code":0,"data":{
        "bvid":"${meta.string("sampleBvid")}","aid":${meta.string("sampleAid")},"title":"双语课程","duration":922,
        "owner":{"name":"BiliScript"},"pages":[
            {"cid":$cid,"page":1,"part":"导论","duration":461},
            {"cid":${cid + 1},"page":2,"part":"实例","duration":461}
        ]}}"""
}

private fun subtitleBlockedFixture(blockedField: String): (String, ByteArray?) -> String? = { url, _ ->
    when {
        "/x/player/" in url -> """{"code":0,"data":{$blockedField"subtitle":{"subtitles":[]}}}"""
        "/x/v2/dm/" in url -> """{"code":0,"data":{"subtitle":{"subtitles":[]}}}"""
        else -> null
    }
}

private suspend fun runAutoTranscribeScenario(
    archive: VideoArchive?,
    hasService: Boolean,
    loggedIn: Boolean,
    fixture: ((String, ByteArray?) -> String?)? = null,
    beforeOpen: (suspend () -> Unit)? = null
): Pair<Int, Boolean> {
    val (link, _) = sampleClipMetadata()
    val scope = CoroutineScope(SupervisorJob())
    val host = QuickJsFlowHost(archive) { target, permit, shelf ->
        QuickJsFlowSession(target, permit, shelf, Replay(::asset, fixture = fixture) { yield() }, beforeOpen = beforeOpen)
    }.apply {
        recognitionReady = hasService
        permit = if (loggedIn) Any() else null
    }
    return try {
        val flow = ReadingFlow(host, scope)
        flow.open(link, VideoOpenMode.READER)?.join()
        val result = host.autoTranscribeCount to (flow.state.value.pending != null)
        flow.close()
        result
    } finally {
        scope.cancel()
        host.disposeAll()
    }
}

private suspend fun runAutoTranscribePartSwitchScenario(): Int {
    val (link, _) = sampleClipMetadata()
    val archive = InMemoryVideoArchive()
    val scope = CoroutineScope(SupervisorJob())
    val host = QuickJsFlowHost(archive) { target, permit, shelf ->
        QuickJsFlowSession(target, permit, shelf, Replay(::asset, fixture = { url, _ -> twoPartViewFixture(url) }) { yield() })
    }.apply {
        recognitionReady = true
    }
    return try {
        val flow = ReadingFlow(host, scope)
        flow.open(link, VideoOpenMode.READER)?.join()
        val p2 = checkNotNull(flow.state.value.activeClip).pages[1]
        assertTrue(flow.selectPage(p2))
        val count = host.autoTranscribeCount
        flow.close()
        count
    } finally {
        scope.cancel()
        host.disposeAll()
    }
}

class ReadingFlowReplayTest {
    @Test fun partHitOverridesSavedPositionAndRejectsReorderedDirectory() = runBlocking {
        val archive = InMemoryVideoArchive()
        val host = QuickJsFlowHost(archive) { target, permit, shelf ->
            QuickJsFlowSession(target, permit, shelf, Replay(::asset, fixture = { url, _ -> twoPartViewFixture(url) }) {})
        }
        val flow = ReadingFlow(host, this)
        try {
            flow.open(sampleClipMetadata().first, VideoOpenMode.READER)?.join()
            val first = host.createdSessions.single()
            val page = first.reader.searchParts(PartSearchRequest("AI", "video", "实例")).last()
            val hit = page.hits.last()
            val target = PartSearchTarget(page.entry.bvid, checkNotNull(page.entry.cid), 2, hit.from)
            val rejected = runCatching { flow.openPartHit(target.copy(cid = "999")) }.exceptionOrNull()
            assertTrue(rejected is ReadingSubtitleUnavailable)
            assertSame(first, flow.state.value.session)
            assertFalse(first.closed)
            assertTrue(flow.openPartHit(target))
            val position = flow.state.value.selectedCueIndex
            val track = checkNotNull(flow.state.value.activeClip).tracks.first()
            assertEquals(track.cueStarts.indexOfLast { it <= hit.from }, position)
            assertTrue(position > 0)
            flow.selectCue(0)
            assertTrue(flow.openPartHit(target))
            assertEquals(position, flow.state.value.selectedCueIndex)
            assertEquals(target.clipKey, archive.selectCalls.last().first)
            assertEquals(0, host.autoTranscribeCount)
        } finally {
            flow.close()
            host.disposeAll()
        }
    }

    @Test fun sharedReadingFlowReplayMatchesExpectedSummary() = runBlocking {
        val summary = verifyReadingFlowReplay()
        assertEquals(
            "sha256=ok main_vs_share=ok part_switch=ok track_positions=ok translation_cache=ok auto_asr=ok",
            summary
        )
    }

    @Test fun mainAppQuickJsReplayRestoresArchivePersistsTranslationsAndTracksPositions() = runBlocking {
        withTimeout(30_000) {
            val (link, _) = sampleClipMetadata()
            val archive = InMemoryVideoArchive()
            val scope = CoroutineScope(SupervisorJob())
            val firstHost = QuickJsFlowHost(archive) { target, permit, shelf ->
                QuickJsFlowSession(target, permit, shelf, Replay(::asset) { yield() }, sampleMode = true)
            }
            val secondHost = QuickJsFlowHost(archive) { target, permit, shelf ->
                QuickJsFlowSession(target, permit, shelf, Replay(::asset) { yield() }, sampleMode = true)
            }
            try {
                val probeFlow = ReadingFlow(firstHost, scope)
                probeFlow.open(link, VideoOpenMode.READER)?.join()
                val firstSession = probeFlow.state.value.session as QuickJsFlowSession
                val firstVideo = checkNotNull(firstSession.videoModel)
                val zh = firstVideo.tracks.first { it.code == "zh" }
                val en = firstVideo.tracks.first { it.code == "en" }
                val reading = checkNotNull(firstSession.reading)
                val notes = reading.notes(zh)
                val overview = Overview(
                    """{"summary":"离线概览","chapters":[{"from":0,"title":"开场","summary":"要点"}],"questions":["继续？"]}""".asObject()
                )
                notes.saveOverview(overview)
                notes.toggle(listOf(2))
                archive.cacheTranscription(firstVideo.clipKey, cachedAsrPayload())

                probeFlow.selectCue(5)
                probeFlow.selectTrack("en")
                probeFlow.selectCue(3)
                probeFlow.selectTrack("zh")
                assertEquals(5, probeFlow.state.value.selectedCueIndex)
                probeFlow.selectTrack("en")
                assertEquals(3, probeFlow.state.value.selectedCueIndex)

                val translatedLines = checkNotNull(firstSession.reader.translate(zh, "en") {})
                val translatedTrack = zh.translated("en", translatedLines)
                val baseProfile = checkNotNull(firstSession.reader.translationProfile)
                val store = checkNotNull(firstSession.reader.translations)
                assertTrue(store.save(zh, translatedTrack, baseProfile))
                assertTrue(archive.translations.containsKey(Triple(firstVideo.clipKey, "zh", "en")))

                val rotatedKeyModel = ChatModel("https://service.test/v1", "fixture-model", "rotated-api-key")
                val cachedHit = store.read(zh, "en", rotatedKeyModel.translationProfile)
                assertEquals(translatedLines, cachedHit?.cues?.map(Cue::content))

                val differentModel = ChatModel("https://service.test/v1", "fixture-model-v2", "fixture")
                assertNull(store.read(zh, "en", differentModel.translationProfile))

                val differentProtocol = ChatModel(
                    baseUrl = "https://service.test/v1",
                    name = "fixture-model",
                    apiKey = "fixture",
                    enableCostGuard = false,
                    providerId = "ios-model",
                    providerName = "fixture-model",
                    presetId = "custom",
                    protocol = "anthropic",
                    models = listOf("fixture-model"),
                    enabled = true,
                    requiresKey = true
                )
                assertNull(store.read(zh, "en", differentProtocol.translationProfile))

                val editedTextTrack = zh.copy(
                    cues = listOf(zh.cues.first().copy(content = "改写后的首句")) + zh.cues.drop(1)
                )
                assertNull(store.read(editedTextTrack, "en", baseProfile))

                val shiftedTimeTrack = zh.copy(
                    cues = listOf(zh.cues.first().copy(end = zh.cues.first().end + 0.5)) + zh.cues.drop(1)
                )
                assertNull(store.read(shiftedTimeTrack, "en", baseProfile))
                probeFlow.close()

                val reopenedFlow = ReadingFlow(secondHost, scope)
                reopenedFlow.open(link, VideoOpenMode.READER)?.join()
                val reopenedSession = reopenedFlow.state.value.session as QuickJsFlowSession
                val reopenedVideo = checkNotNull(reopenedSession.videoModel)
                assertEquals(listOf(firstVideo.clipKey, firstVideo.clipKey), archive.visitedClips)
                assertTrue(reopenedVideo.tracks.any { it.code == "asr" })
                assertEquals("en", reopenedFlow.state.value.activeTrack)
                assertEquals(3, reopenedFlow.state.value.selectedCueIndex)
                reopenedFlow.selectTrack("zh")
                assertEquals("zh", reopenedFlow.state.value.activeTrack)
                assertEquals(5, reopenedFlow.state.value.selectedCueIndex)

                val reopenedReading = checkNotNull(reopenedSession.reading)
                val reopenedNotes = reopenedReading.notes(zh)
                assertEquals(overview.analysis, reopenedNotes.overview?.analysis)
                assertEquals(listOf(zh.cues[2].from), reopenedNotes.marks)
                val reopenedTranslation = checkNotNull(reopenedSession.reader.translations)
                    .read(zh, "en", rotatedKeyModel.translationProfile)
                assertEquals(translatedLines, reopenedTranslation?.cues?.map(Cue::content))

                reopenedReading.activate(en)
                assertEquals("en", reopenedFlow.state.value.activeTrack)
                assertEquals(3, reopenedFlow.state.value.selectedCueIndex)
                reopenedReading.select(en, 2)
                assertEquals("en", reopenedFlow.state.value.activeTrack)
                assertEquals(2, reopenedFlow.state.value.selectedCueIndex)

                reopenedFlow.back()
                assertFalse(reopenedFlow.state.value.reading)
                assertSame(reopenedSession, reopenedFlow.state.value.session)
                reopenedFlow.resume(null)
                assertTrue(reopenedFlow.state.value.reading)
                assertEquals("en", reopenedFlow.state.value.activeTrack)
                assertEquals(2, reopenedFlow.state.value.selectedCueIndex)
                reopenedFlow.close()
            } finally {
                scope.cancel()
                firstHost.disposeAll()
                secondHost.disposeAll()
            }
        }
    }

    @Test fun shareExtensionQuickJsReplayRunsWithoutArchiveOrShelfPersistence() = runBlocking {
        withTimeout(30_000) {
            val (link, _) = sampleClipMetadata()
            val scope = CoroutineScope(SupervisorJob())
            val host = QuickJsFlowHost(archive = null, openMode = VideoOpenMode.COPY) { target, permit, shelf ->
                QuickJsFlowSession(target, permit, shelf, Replay(::asset) { yield() }, sampleMode = true)
            }
            try {
                val flow = ReadingFlow(host, scope)
                assertEquals(VideoOpenMode.READER, flow.state.value.opening)
                flow.open(link, VideoOpenMode.READER)?.join()
                val session = flow.state.value.session as QuickJsFlowSession
                val video = checkNotNull(session.videoModel)
                val zh = video.tracks.first { it.code == "zh" }
                assertTrue(flow.state.value.reading)
                assertNull(session.reading)
                assertNull(session.reader.translations)

                val translated = checkNotNull(session.reader.translate(zh, "en") {})
                assertEquals(zh.cues.size, translated.size)
                assertTrue(translated.all { it.startsWith("示例译文 ") })

                flow.selectCue(4)
                flow.selectTrack("en")
                flow.selectCue(2)
                flow.selectTrack("zh")
                assertEquals(4, flow.state.value.selectedCueIndex)
                flow.selectTrack("en")
                assertEquals(2, flow.state.value.selectedCueIndex)

                flow.back()
                assertFalse(flow.state.value.reading)
                assertNull(flow.state.value.session)
                assertTrue(session.closed)
            } finally {
                scope.cancel()
                host.disposeAll()
            }
        }
    }

    @Test fun partSwitchFailureCancellationAndDeclinePreserveOriginalQuickJsSession() = runBlocking {
        withTimeout(30_000) {
            val (link, _) = sampleClipMetadata()
            val archive = InMemoryVideoArchive()
            val scope = CoroutineScope(SupervisorJob())
            val streamStarted = CompletableDeferred<Unit>()
            val holdStream = CompletableDeferred<Unit>()
            val hangStarted = CompletableDeferred<Unit>()
            var p2Mode = "fail"
            var replyChunks = 0
            val host = QuickJsFlowHost(archive) { target, permit, shelf ->
                val isSecondPart = target != null && "?p=2" in target
                val replay = Replay(::asset, fixture = { url, _ -> twoPartViewFixture(url) }) {
                    if (!isSecondPart && ++replyChunks == 2) {
                        streamStarted.complete(Unit)
                        holdStream.await()
                    } else {
                        yield()
                    }
                }
                val gate: (suspend () -> Unit)? = if (!isSecondPart) null else {
                    {
                        when (p2Mode) {
                            "fail" -> throw IllegalStateException("network-down")
                            "hang" -> {
                                hangStarted.complete(Unit)
                                awaitCancellation()
                            }
                        }
                    }
                }
                QuickJsFlowSession(target, permit, shelf, replay, sampleMode = !isSecondPart, beforeOpen = gate)
            }
            try {
                val flow = ReadingFlow(host, scope)
                flow.open(link, VideoOpenMode.READER)?.join()
                val p1Session = flow.state.value.session as QuickJsFlowSession
                val p1Video = checkNotNull(p1Session.videoModel)
                val p2Page = p1Video.pages[1]
                flow.selectCue(4)
                val activeReply = p1Session.startStreamingReply(scope, p1Video.tracks.first(), "查找 AI")
                streamStarted.await()

                val failed = runCatching { flow.selectPage(p2Page) }.exceptionOrNull()
                assertEquals("network-down", failed?.message)
                assertSame(p1Session, flow.state.value.session)
                assertTrue(flow.state.value.reading)
                assertEquals(1, flow.state.value.activeClip?.pageIndex)
                assertEquals(4, flow.state.value.selectedCueIndex)
                assertFalse(p1Session.closed)
                assertFalse(activeReply.stopped)
                assertTrue(host.createdSessions.last().closed)

                p2Mode = "hang"
                val cancelJob = scope.launch { flow.selectPage(p2Page) }
                hangStarted.await()
                cancelJob.cancel()
                cancelJob.join()
                assertSame(p1Session, flow.state.value.session)
                assertTrue(flow.state.value.reading)
                assertEquals(1, flow.state.value.activeClip?.pageIndex)
                assertEquals(4, flow.state.value.selectedCueIndex)
                assertFalse(p1Session.closed)
                assertFalse(activeReply.stopped)
                assertTrue(host.createdSessions.last().closed)

                p2Mode = "ok"
                val declineJob = scope.launch { flow.selectPage(p2Page) }
                flow.state.first { it.confirmingSwitch }
                flow.dismissSwitch()
                declineJob.join()
                assertSame(p1Session, flow.state.value.session)
                assertTrue(flow.state.value.reading)
                assertEquals(1, flow.state.value.activeClip?.pageIndex)
                assertEquals(4, flow.state.value.selectedCueIndex)
                assertFalse(p1Session.closed)
                assertFalse(activeReply.stopped)
                assertTrue(host.createdSessions.last().closed)

                val confirmJob = scope.launch { flow.selectPage(p2Page) }
                flow.state.first { it.confirmingSwitch }
                flow.confirmSwitch()
                confirmJob.join()
                assertTrue(activeReply.stopped)
                assertTrue(p1Session.closed)
                assertTrue(flow.state.value.reading)
                assertEquals(2, flow.state.value.activeClip?.pageIndex)
                assertNotEquals(p1Video.clipKey, flow.state.value.activeClip?.clipKey)
                flow.close()
            } finally {
                holdStream.complete(Unit)
                scope.cancel()
                host.disposeAll()
            }
        }
    }

    @Test fun autoTranscriptionTriggersOnlyWhenEligibleAndConfigured() = runBlocking {
        withTimeout(30_000) {
            val archive = InMemoryVideoArchive()
            val normal = runAutoTranscribeScenario(archive, hasService = true, loggedIn = false)
            assertEquals(0 to false, normal)

            val partSwitchWithSubtitles = runAutoTranscribePartSwitchScenario()
            assertEquals(0, partSwitchWithSubtitles)

            val eligibleConfigured = runAutoTranscribeScenario(
                archive, hasService = true, loggedIn = false, fixture = subtitleBlockedFixture("")
            )
            assertEquals(1 to true, eligibleConfigured)

            val unconfigured = runAutoTranscribeScenario(
                archive, hasService = false, loggedIn = false, fixture = subtitleBlockedFixture("")
            )
            assertEquals(0 to true, unconfigured)

            val shareExtension = runAutoTranscribeScenario(
                archive = null, hasService = true, loggedIn = false, fixture = subtitleBlockedFixture("")
            )
            assertEquals(0 to false, shareExtension)

            val loginRequiredLoggedOut = runAutoTranscribeScenario(
                archive, hasService = true, loggedIn = false,
                fixture = subtitleBlockedFixture(""""need_login_subtitle":true,""")
            )
            assertEquals(0 to true, loginRequiredLoggedOut)

            val loginRequiredLoggedIn = runAutoTranscribeScenario(
                archive, hasService = true, loggedIn = true,
                fixture = subtitleBlockedFixture(""""need_login_subtitle":true,""")
            )
            assertEquals(0 to true, loginRequiredLoggedIn)

            val paidExclusive = runAutoTranscribeScenario(
                archive, hasService = true, loggedIn = false,
                fixture = subtitleBlockedFixture(""""is_upower_exclusive":true,""")
            )
            assertEquals(0 to true, paidExclusive)

            val fetchError = runAutoTranscribeScenario(
                archive, hasService = true, loggedIn = false,
                beforeOpen = {
                    throw ReadingSubtitleUnavailable("字幕请求失败", asrEligible = true, reason = "no-subtitles", fetchState = "error")
                }
            )
            assertEquals(0 to true, fetchError)

            assertTrue(shouldAutoTranscribe(offerRecognition = true, showLoginAction = false, hasRecognitionService = true))
            assertFalse(shouldAutoTranscribe(offerRecognition = true, showLoginAction = true, hasRecognitionService = true))
            assertFalse(shouldAutoTranscribe(offerRecognition = false, showLoginAction = false, hasRecognitionService = true))
            assertFalse(shouldAutoTranscribe(offerRecognition = true, showLoginAction = false, hasRecognitionService = false))
        }
    }
}
