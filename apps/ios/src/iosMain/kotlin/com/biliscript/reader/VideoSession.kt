package com.biliscript.reader

import com.biliscript.mobile.reader.ActiveSessionTask
import com.biliscript.mobile.reader.DerivedCacheArchive
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.reader.PartSearchTarget
import com.biliscript.mobile.reader.ReaderDestination
import com.biliscript.mobile.reader.ReadingClip
import com.biliscript.mobile.reader.ReadingFlow
import com.biliscript.mobile.reader.ReadingFlowHost
import com.biliscript.mobile.reader.ReadingFlowState
import com.biliscript.mobile.reader.ReadingSession
import com.biliscript.mobile.reader.ReadingVisitRequest
import com.biliscript.mobile.reader.SubtitleAccess
import com.biliscript.mobile.reader.TrackPositionTracker
import com.biliscript.mobile.reader.TrackSnapshot
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.runtime.*
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.core.ReadingInput
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.*
import platform.Foundation.NSProcessInfo

interface AppleCacheStore {
    fun sessionCache(): AppleSessionCache
}

interface AppleSessionCache : DerivedCacheArchive {
    fun enterVideo(clip: String)
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal class VideoSession(
    val link: String?, parent: CoroutineScope, private val drafts: ReaderDrafts,
    private val authorization: BiliRequestSession?, entry: VideoEntry, private val history: VideoHistory,
    cache: AppleCacheStore? = null
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    var page: ReaderSessionState? = null
        private set

    val source = if (link != null) PublicVideo(link, biliSession = authorization, entry = entry) else Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        richMedia = NSProcessInfo.processInfo.arguments.let { "-OfflineSample" in it && "-RichMediaReply" in it },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    // 带账号请求可能返回仅此账号可见的字幕，不能进入匿名离线缓存。
    private val sessionCache = if (link != null) cache?.sessionCache() else null
    private val storage = MemoryStorage(
        cache = sessionCache.takeIf { authorization == null },
        deferCacheWrites = true,
        invalidation = sessionCache,
        historyIndex = history.index
    )
    var cacheFailure: String? = null
        private set
    val reader = CoreReader(thread, source, ::installAppleBindings, storage = storage)
    var video: Video? = null
        private set

    private var resolved: ReadingInput.Video? = null

    suspend fun resolveArticle(): MobileArticle? {
        if (link == null || resolved != null || video != null) return null
        val target = reader.resolveReadingInput(link)
        authorization?.checkActive()
        return when (target) {
            is ReadingInput.Video -> {
                resolved = target
                null
            }
            is ReadingInput.Article -> target.article
        }
    }

    suspend fun prepare(transcript: suspend (String) -> String?): Video {
        video?.let { return it }
        var unavailable: SubtitleUnavailable? = null
        val publicVideo = try {
            if (link == null) reader.open() else reader.open(checkNotNull(resolved).input)
        } catch (e: SubtitleUnavailable) {
            if (!e.asrEligible) throw e
            unavailable = e
            null
        }
        val cached = if (reader.sample) null else transcript(reader.clipKey)
        val restored = try {
            cached?.let { reader.restoreTranscription(it, publicVideo) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        authorization?.checkActive()
        val result = restored ?: publicVideo ?: throw checkNotNull(unavailable)
        video = result
        return result
    }

    suspend fun transcribe(
        snapshot: RecognitionSnapshot, audio: AudioSource, archive: VideoArchive, notify: (TranscriptionFrame) -> Unit
    ): Video? = withRecognition(snapshot, audio) {
        reader.transcribeWithPreview(snapshot, archive, notify)?.also {
            authorization?.checkActive()
            video = it
        }
    }

    suspend fun <T> withRecognition(snapshot: RecognitionSnapshot, audio: AudioSource, block: suspend () -> T): T {
        check(source is PublicVideo && source.transcription == null)
        source.transcription = Transcription(snapshot, audio)
        try {
            return source.withRecognition(snapshot, block = block)
        } finally {
            audio.close()
            source.transcription = null
        }
    }

    fun matches(target: String?, permit: BiliRequestSession?) =
        authorization === permit && (link == target || link != null && target != null && video?.url == target)

    fun enter(clip: Video, archive: VideoArchive?, tracker: TrackPositionTracker, visit: ReaderVisit?) {
        val existing = page
        if (existing != null) {
            if (visit != null) existing.visit(visit)
            return
        }
        val reading = if (archive == null || reader.sample) null else {
            ReadingState(archive, clip, visit?.track, tracker, history)
        }
        if (reading != null) {
            sessionCache?.enterVideo(clip.clipKey)
            try {
                storage.flushDerived()
            } catch (_: IllegalStateException) {
                cacheFailure = "离线字幕未能保存。请检查设备存储空间后重新打开视频。"
            }
            reader.translations = TranslationStore(checkNotNull(archive), clip.clipKey, ::saveAppleTranslationLanguage)
        }
        page = ReaderSessionState(clip, reading, scope, if (reading != null) drafts else null, visit)
    }

    fun configure(models: SavedModels?, subtitles: SubtitlePreferences?) {
        if (source !is PublicVideo) return
        source.configure(models, subtitles)
        if (source.transcription == null) reader.stopIfRevoked()
    }

    fun close() {
        page?.let { it.drafts?.leave(it) }
        reader.stop()
        scope.cancel()
        if (source is PublicVideo) {
            source.transcription?.audio?.close()
            source.close()
        }
        // 在引擎线程释放 QuickJS 后才可关闭线程。
        CoroutineScope(Dispatchers.Default).launch {
            try {
                reader.close()
            } finally {
                thread.close()
            }
        }
    }
}

private class VideoClip(val video: Video) : ReadingClip {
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

private fun ReaderVisit.toVisitRequest() = ReadingVisitRequest(
    track = track,
    payload = this
)

internal class VideoFlow(
    private val entry: VideoEntry,
    private val archive: VideoArchive?,
    private val scope: CoroutineScope,
    private val account: AppleBiliAccount?,
    private val history: VideoHistory,
    private val copySummary: (String) -> Unit,
    private val share: (String) -> Unit
) {
    var article by mutableStateOf<MobileArticle?>(null)
        private set
    private var articleChat: AppleChatSession? = null
    val tasks = if (archive == null) null else (entry as? TaskEntry)?.taskHost()
    private val drafts = ReaderDrafts()

    var preview by mutableStateOf<TranscriptionFrame?>(null)
        private set

    private val stateHolder = mutableStateOf(ReadingFlowState())
    private val state: ReadingFlowState get() = stateHolder.value

    private inner class ManagedSession(val raw: VideoSession) : ReadingSession {
        private var cachedClip: VideoClip? = null

        override val link: String? get() = raw.link
        override val clipKey: String get() = raw.reader.clipKey
        override val sample: Boolean get() = raw.reader.sample
        override val entered: Boolean get() = raw.page != null
        override val video: ReadingClip?
            get() = raw.video?.let { current ->
                cachedClip?.takeIf { it.video === current } ?: VideoClip(current).also { cachedClip = it }
            }
        override val transcriptionData: String? get() = raw.reader.transcription

        override fun matches(target: String?, permit: Any?): Boolean =
            raw.matches(target, permit as? BiliRequestSession)

        override fun reloadServices() = raw.reloadServices()

        override fun stopIfRecognitionChanged() = raw.stopIfRecognitionChanged()

        override suspend fun resolveRedirect(): Any? = raw.resolveArticle()

        override suspend fun prepare(readCachedTranscript: suspend (String) -> String?): ReadingClip =
            VideoClip(raw.prepare(readCachedTranscript)).also { cachedClip = it }

        override fun enter(clip: ReadingClip, tracker: TrackPositionTracker, visit: ReadingVisitRequest?) {
            raw.enter((clip as VideoClip).video, archive, tracker, visit?.payload as? ReaderVisit)
        }

        override fun activeTask(): ActiveSessionTask? = raw.page?.activeSessionTask()

        override fun stop() = raw.reader.stop()

        override fun close() = raw.close()
    }

    private inner class FlowHost : ReadingFlowHost {
        override val archive: VideoArchive? get() = this@VideoFlow.archive
        override fun normalizeLink(input: String): String? = entry.normalizeLink(input)
        override fun currentPermit(link: String?): Any? = account?.videoSession()
        override fun defaultOpenMode(): VideoOpenMode = appleVideoOpenMode()
        override fun hasRecognitionService(): Boolean = entry.recognitionSnapshot().service != null

        override fun createSession(link: String?, permit: Any?): ReadingSession =
            ManagedSession(VideoSession(link, scope, drafts, permit as? BiliRequestSession, entry, history, archive as? AppleCacheStore))

        override fun copySummary(text: String) = copySummary.invoke(text)

        override fun shareSummary(text: String) = share.invoke(text)

        override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) {
            val snapshot = entry.recognitionSnapshot()
            if (snapshot.service != null) startTranscription(snapshot)
        }

        override fun onBeforeOpen() = leaveArticle()

        override fun onRedirected(target: Any) {
            article = target as MobileArticle
        }

        override fun onForgetVideo(clipKey: String) {
            drafts.forget(clipKey)
            history.removeClip(clipKey)
            tasks?.forgetTask(clipKey)
        }
    }

    private val shared = ReadingFlow(FlowHost(), scope) { next ->
        stateHolder.value = next
        if (next.progress == null) preview = null
    }.also {
        stateHolder.value = it.state.value
    }

    val switch = VideoSwitch.attached(shared.switch) { state.switchPrompt }

    val session: VideoSession? get() = (state.session as? ManagedSession)?.raw
    val opening: VideoOpenMode get() = state.opening
    val reading: Boolean get() = state.reading
    val loading: Boolean get() = state.loading
    val error: String? get() = state.error ?: session?.cacheFailure
    val deleting: Boolean get() = state.deleting
    val progress: String? get() = state.progress
    val transcriptionDestination: VideoOpenMode? get() = state.transcriptionDestination

    val subtitleAccess: SubtitleAccess?
        get() = state.subtitleAvailability(loggedIn = account?.videoSession() != null)?.let(::SubtitleAccess)
    val canTranscribe: Boolean get() = subtitleAccess?.offerRecognition == true

    private fun VideoSession.reloadServices() {
        if (archive != null) reader.chatSettings = appleChatSettings()
        if (reader.sample) return
        reader.taskHost = tasks
        reader.accountLibrary = { account?.library }
        reader.chatTranscript = ::chatTranscript
        val saved = entry.models(false).readModels()
        configure(saved, archive?.let { appleSubtitlePreferences(saved) })
    }

    fun articleConversations(elapsed: () -> Long): GeneralConversations {
        checkNotNull(article)
        val chat = articleChat ?: AppleChatSession(
            entry, archive, scope, elapsed, offline = false, account = account, chatTranscript = null, sharedIndex = history.index
        ).also { articleChat = it }
        return chat.conversations
    }

    private fun leaveArticle() {
        articleChat?.close()
        articleChat = null
        article = null
    }

    fun refreshModel() {
        articleChat?.refreshModel()
        shared.refreshModel()
    }

    private fun VideoSession.stopIfRecognitionChanged() {
        val snapshot = (source as? PublicVideo)?.transcription?.snapshot ?: return
        if (!snapshot.matches(entry.recognitionSnapshot())) reader.stop()
    }

    suspend fun chatTranscript(video: ChatVideoRequest): String? = withContext(Dispatchers.Main) {
        val shelf = archive ?: return@withContext null
        if (!video.transcribe) return@withContext shelf.readTranscription(video.key)
        shared.runLinkedTranscription(
            key = video.key,
            stop = video.stop,
            prepare = {
                val snapshot = entry.recognitionSnapshot()
                if (snapshot.service == null) throw SubtitleUnavailable("请先在设置的“字幕识别”中配置可用的语音模型。")
                val clip = video.clip
                val url = clip.string("url")
                val reserved = shelf.prepareChatTranscription(
                    video.key, clip.string("title"), clip["author"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    url, clip["coverUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                )
                if (!reserved) throw SubtitleUnavailable("无法保存转写，请检查本机书架后重试。")
                // 聊天 worker 正在等待此调用。使用独立引擎转写，不打开或替换当前的伴读页面。
                snapshot to VideoSession(url, scope, ReaderDrafts(), authorization = null, entry = entry, history = history)
            },
            onCancel = { (_, task) -> task.reader.stop() },
            onRefresh = { (_, task) -> task.stopIfRecognitionChanged() },
            onCleanup = { (_, task) -> task.close() }
        ) { (snapshot, task) ->
            val data = task.withRecognition(snapshot, entry.audioSource()) {
                task.reader.transcribeLink(video, snapshot, shelf)
            }
            if (data != null) shelf.cacheTranscription(video.key, data)
            data
        }
    }

    fun open(input: String?, destination: VideoOpenMode?, visit: ReaderVisit? = null) {
        shared.open(input, destination, visit?.toVisitRequest())
    }

    fun retrySubtitles() {
        shared.retrySubtitles()
    }

    fun transcribe(service: ChatModel) {
        if (!canTranscribe || archive == null) return
        val confirmed = entry.recognitionSnapshot(service, paidConfirmed = true)
        if (!confirmed.matches(entry.recognitionSnapshot())) {
            shared.setError("语音服务已变化，请重新确认转写。")
            return
        }
        startTranscription(confirmed)
    }

    private fun startTranscription(confirmed: RecognitionSnapshot) {
        val current = session ?: return
        val shelf = archive ?: return
        if (state.pending?.destination == null || !canTranscribe || loading) return
        val lease = tasks?.beginTask(current.reader::stop)
        if (lease?.expired == true) {
            shared.setError("请回到应用后重试转写。")
            return
        }
        preview = null
        val started = shared.startTranscription(
            initialProgress = "正在获取音轨…",
            run = { activeSession, updateProgress ->
                val videoSession = (activeSession as ManagedSession).raw
                coroutineScope {
                    val events = Channel<TranscriptionFrame>(Channel.CONFLATED)
                    val reporter = launch {
                        for (frame in events) {
                            updateProgress(frame.message)
                            preview = frame
                        }
                    }
                    try {
                        videoSession.transcribe(confirmed, entry.audioSource(), shelf) { events.trySend(it) }
                            ?.also { preview = null }
                            ?.let(::VideoClip)
                    } finally {
                        events.close()
                        reporter.cancel()
                    }
                }
            },
            onFinished = { activeSession, destination, outcome ->
                val videoSession = (activeSession as ManagedSession).raw
                if (session === videoSession) preview = null
                val taskOutcome = when (outcome) {
                    ReadingFlow.TranscriptionOutcome.DONE -> TaskOutcome.DONE
                    ReadingFlow.TranscriptionOutcome.CANCELLED -> TaskOutcome.CANCELLED
                    ReadingFlow.TranscriptionOutcome.FAILED -> TaskOutcome.FAILED
                }
                lease?.finish(
                    taskOutcome,
                    if (destination == VideoOpenMode.READER) TaskTarget(TaskKind.TRANSCRIPTION, videoSession.reader.clipKey) else null
                )
            }
        )
        if (started == null) lease?.finish(TaskOutcome.CANCELLED, null)
    }

    suspend fun selectPage(page: VideoPageItem) {
        shared.selectPage(page)
    }

    suspend fun openPartHit(target: PartSearchTarget) {
        if (shared.openPartHit(target)) {
            session?.page?.visit(ReaderVisit(null, ReaderDestination.SUBTITLES, target.seconds))
        }
    }

    fun deleteConversation(record: VideoConversation, onDeleted: () -> Unit) {
        val storage = archive as? VideoConversationArchive ?: return
        if (loading || deleting) return
        val page = session?.page?.takeIf { it.video.clipKey == record.clip }
        val chat = page?.chats?.get(record.track)
        if (chat != null && (chat.summarizing || chat.translation.running)) {
            shared.setError("当前字幕轨仍在生成总结或翻译，请完成或停止后再删除对话。")
            return
        }
        shared.setDeleting(true)
        shared.setError(null)
        scope.launch {
            try {
                if (record.deleteFrom(storage, page, drafts)) {
                    history.remove(VideoTopic.fromStorage(record.clip, record.track))
                    tasks?.forgetVideoChat(record.clip, record.track)
                    archive.refresh()
                    onDeleted()
                } else {
                    shared.setError("未能删除这条视频对话，请刷新历史记录后重试。")
                }
            } finally {
                shared.setDeleting(false)
            }
        }
    }

    fun forgetVideo(clip: String) = shared.forgetVideo(clip)

    fun resume(visit: ReaderVisit? = null) {
        if (loading || deleting) return
        if (session?.page == null) return
        leaveArticle()
        shared.resume(visit?.toVisitRequest())
    }

    fun back() {
        leaveArticle()
        shared.back()
    }

    fun cancel() = shared.cancel()

    fun close() {
        leaveArticle()
        shared.close()
        preview = null
    }
}
