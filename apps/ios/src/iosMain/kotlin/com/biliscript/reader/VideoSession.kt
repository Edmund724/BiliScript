package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.runtime.*
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.reader.SubtitleAccess
import com.biliscript.mobile.reader.VideoPageItem
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.*
import platform.Foundation.NSProcessInfo

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal class VideoSession(
    val link: String?, parent: CoroutineScope, private val drafts: ReaderDrafts,
    private val authorization: BiliRequestSession?
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    var page: ReaderSessionState? = null
        private set

    val source = if (link != null) PublicVideo(link, biliSession = authorization) else Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        richMedia = NSProcessInfo.processInfo.arguments.let { "-OfflineSample" in it && "-RichMediaReply" in it },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    val reader = CoreReader(thread, source, ::installAppleBindings)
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

    fun enter(clip: Video, archive: VideoArchive?, visit: ReaderVisit?) {
        val existing = page
        if (existing != null) {
            existing.reading?.recordVisit()
            if (visit != null) existing.visit(visit)
            return
        }
        val reading = if (archive == null || reader.sample) null else {
            ReadingState(archive, clip, visit?.track).also {
                reader.transcription?.let { data -> archive.cacheTranscription(clip.clipKey, data) }
            }
        }
        if (reading != null) reader.translations = TranslationStore(checkNotNull(archive), clip.clipKey, ::saveAppleTranslationLanguage)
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

internal class VideoFlow(
    private val entry: VideoEntry,
    private val archive: VideoArchive?,
    private val scope: CoroutineScope,
    private val account: AppleBiliAccount?,
    private val copySummary: (String) -> Unit,
    private val share: (String) -> Unit
) {
    var session by mutableStateOf<VideoSession?>(null)
        private set
    var article by mutableStateOf<MobileArticle?>(null)
        private set
    private var articleChat: AppleChatSession? = null
    var opening by mutableStateOf(if (archive == null) VideoOpenMode.READER else appleVideoOpenMode())
        private set
    var reading by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var deleting by mutableStateOf(false)
        private set
    val tasks = if (archive == null) null else (entry as? TaskEntry)?.taskHost()
    val switch = VideoSwitch()
    private val drafts = ReaderDrafts()
    private var requestedVisit: ReaderVisit? = null
    private var request: Job? = null
    private class PendingSubtitle(val destination: VideoOpenMode, val cause: SubtitleUnavailable)
    private class LinkedTranscription(val key: String, val session: VideoSession) {
        val result = CompletableDeferred<String?>()
    }
    private var linked: LinkedTranscription? = null
    private var pending by mutableStateOf<PendingSubtitle?>(null)
    val subtitleAccess: SubtitleAccess? get() = if (loading) null else
        pending?.cause?.access(loggedIn = account?.videoSession() != null)
    val canTranscribe get() = subtitleAccess?.offerRecognition == true
    var progress by mutableStateOf<String?>(null)
        private set
    var preview by mutableStateOf<TranscriptionFrame?>(null)
        private set
    val transcriptionDestination: VideoOpenMode? get() = if (progress != null) pending?.destination else null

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
            entry, archive, scope, elapsed, offline = false, account = account, chatTranscript = null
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
        if (archive != null) opening = appleVideoOpenMode()
        linked?.session?.stopIfRecognitionChanged()
        val current = session ?: return
        current.reloadServices()
        current.stopIfRecognitionChanged()
    }

    private fun VideoSession.stopIfRecognitionChanged() {
        val snapshot = (source as? PublicVideo)?.transcription?.snapshot ?: return
        if (!snapshot.matches(entry.recognitionSnapshot())) reader.stop()
    }

    private suspend fun readingTranscript(key: String): String? =
        archive?.readTranscription(key) ?: linked?.takeIf { it.key == key }?.result?.await()

    suspend fun chatTranscript(video: ChatVideoRequest): String? = withContext(Dispatchers.Main) {
        val shelf = archive ?: return@withContext null
        if (!video.transcribe) return@withContext shelf.readTranscription(video.key)
        // 同一分 P 只上传一次。等待者取消时保留发起方的任务。
        while (true) {
            val previous = linked ?: break
            val result = select {
                video.stop.onAwait { null }
                previous.result.onAwait { it }
            }
            if (video.stop.isCompleted || video.key == previous.key) return@withContext result
        }
        if (video.stop.isCompleted) return@withContext null
        val current = session?.takeIf { it.reader.clipKey == video.key }
        val active = request
        if (current != null && progress != null && active != null) {
            return@withContext select {
                video.stop.onAwait { null }
                active.onJoin { current.reader.transcription }
            }
        }
        current?.reader?.transcription?.let { return@withContext it }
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
        val task = VideoSession(url, scope, ReaderDrafts(), authorization = null)
        val running = LinkedTranscription(video.key, task)
        linked = running
        var data: String? = null
        try {
            data = task.withRecognition(snapshot, entry.audioSource()) {
                task.reader.transcribeLink(video, snapshot, shelf)
            }
            if (data != null) shelf.cacheTranscription(video.key, data)
            data
        } finally {
            linked = null
            running.result.complete(data)
            task.close()
        }
    }

    private fun present(destination: VideoOpenMode, clip: Video): Boolean {
        pending = null
        return when (destination) {
            VideoOpenMode.READER -> {
                checkNotNull(session).enter(clip, archive, requestedVisit)
                reading = true
                true
            }
            VideoOpenMode.COPY -> {
                copySummary(clip.summaryText(clip.tracks.first()))
                true
            }
            VideoOpenMode.SHARE -> {
                try {
                    share(clip.summaryText(clip.tracks.first()))
                    true
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    error = "无法调起系统分享，请稍后重试。"
                    false
                }
            }
        }
    }

    fun open(input: String?, destination: VideoOpenMode?, visit: ReaderVisit? = null) {
        if (loading || deleting) return
        val link = input?.let(entry::normalizeLink)
        if (input != null && link == null) {
            cancel()
            error = "请粘贴有效的 B 站视频链接、视频编号或图文链接。"
            return
        }
        leaveArticle()
        load(link, destination, visit)
    }

    fun retrySubtitles() {
        val retry = pending ?: return
        if (loading || deleting) return
        // 分 P 可能是 worker 已校验的内部单集标识，只复用当前请求，重新取得账号权限。
        load(session?.link ?: return, retry.destination, requestedVisit)
    }

    private fun load(link: String?, destination: VideoOpenMode?, visit: ReaderVisit?) {
        val permit = link?.let { account?.videoSession() }
        val previous = session?.takeUnless { it.matches(link, permit) }
        if (previous != null && (previous.page == null || destination == null)) close()
        error = null
        loading = true
        request = scope.launch(start = CoroutineStart.LAZY) {
            val operation = coroutineContext.job
            var finished = false
            try {
                if (previous?.page != null && destination != null) {
                    replace(previous, link, permit, destination, visit) { request === operation }
                } else {
                    val current = session ?: VideoSession(link, scope, drafts, permit).also { session = it }
                    refreshModel()
                    pending = null
                    requestedVisit = visit
                    val document = current.resolveArticle()
                    if (request !== operation) return@launch
                    if (document != null) {
                        current.close()
                        session = null
                        article = document
                        return@launch
                    }
                    val clip = current.prepare(::readingTranscript)
                    if (request === operation && destination != null) present(destination, clip)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                if (request !== operation) return@launch
                if (session?.page == null && destination != null && archive != null) {
                    pending = PendingSubtitle(destination, e)
                }
                error = e.message
            } catch (_: Exception) {
                if (request === operation) error = "无法读取 B 站内容，请检查链接、访问权限和网络后重试。"
            } finally {
                if (request === operation) {
                    request = null
                    loading = false
                    finished = true
                }
            }
            if (finished) autoTranscribe()
        }
        request?.start()
    }

    private fun autoTranscribe() {
        val access = subtitleAccess ?: return
        if (!access.offerRecognition || access.showLoginAction) return
        val snapshot = entry.recognitionSnapshot()
        if (snapshot.service != null) startTranscription(snapshot)
    }

    fun transcribe(service: ChatModel) {
        if (!canTranscribe || archive == null) return
        val confirmed = entry.recognitionSnapshot(service, paidConfirmed = true)
        if (!confirmed.matches(entry.recognitionSnapshot())) {
            error = "语音服务已变化，请重新确认转写。"
            return
        }
        startTranscription(confirmed)
    }

    private fun startTranscription(confirmed: RecognitionSnapshot) {
        val current = session ?: return
        val destination = pending?.destination ?: return
        if (!canTranscribe || loading || archive == null) return
        val lease = tasks?.beginTask(current.reader::stop)
        if (lease?.expired == true) {
            error = "请回到应用后重试转写。"
            return
        }
        loading = true
        progress = "正在获取音轨…"
        preview = null
        error = null
        request = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val operation = coroutineContext.job
            var outcome = TaskOutcome.CANCELLED
            val events = Channel<TranscriptionFrame>(Channel.CONFLATED)
            val reporter = launch {
                for (frame in events) {
                    progress = frame.message
                    preview = frame
                }
            }
            try {
                val clip = current.transcribe(confirmed, entry.audioSource(), archive) { events.trySend(it) }
                if (session !== current) return@launch
                if (clip == null) error = "已停止转写。" else {
                    preview = null
                    progress = null
                    outcome = if (present(destination, clip)) TaskOutcome.DONE else TaskOutcome.FAILED
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                outcome = TaskOutcome.FAILED
                if (session === current) error = e.message
            } catch (_: Exception) {
                outcome = TaskOutcome.FAILED
                if (session === current) error = "转写失败，请检查网络和语音模型后重试。"
            } finally {
                events.close()
                reporter.cancel()
                lease?.finish(outcome, if (destination == VideoOpenMode.READER)
                    TaskTarget(TaskKind.TRANSCRIPTION, current.reader.clipKey) else null)
                if (request === operation) request = null
                if (session === current) {
                    progress = null
                    preview = null
                    loading = false
                }
            }
        }
    }

    suspend fun selectPage(page: VideoPageItem) {
        val previous = checkNotNull(session)
        val video = checkNotNull(previous.video)
        // 选集参数来自 worker 的当前快照，包含番剧和课程的内部单集标识。
        require(page in video.pages && page.input.isNotBlank())
        if (loading || deleting || !reading || page.pageIndex == video.pageIndex) return
        replace(previous, page.input, account?.videoSession(), VideoOpenMode.READER, null) {
            reading && !loading && !deleting
        }
        if (session !== previous && !loading) autoTranscribe()
    }

    private suspend fun replace(
        previous: VideoSession, link: String?, permit: BiliRequestSession?, destination: VideoOpenMode,
        visit: ReaderVisit?, current: () -> Boolean
    ) {
        val next = VideoSession(link, scope, drafts, permit)
        try {
            val document = next.resolveArticle()
            if (document != null) {
                if (session === previous && current()) {
                    article = document
                    reading = false
                }
                return
            }
            var retry: SubtitleUnavailable? = null
            switch.open(
                checkNotNull(previous.page), destination,
                current = {
                    session === previous && current() && (link == null || permit === account?.videoSession())
                },
                prepare = {
                    try {
                        next.prepare(::readingTranscript)
                    } catch (e: SubtitleUnavailable) {
                        val access = e.access(loggedIn = permit != null)
                        if (archive == null || !(access.offerRecognition || access.showLoginAction || access.retryFetch)) throw e
                        retry = e
                        null
                    }
                }
            ) { target ->
                if (target != null && destination != VideoOpenMode.READER) {
                    present(destination, target)
                } else {
                    next.reloadServices()
                    if (target != null) next.enter(target, archive, visit)
                    session = next
                    previous.close()
                    requestedVisit = visit
                    pending = retry?.let { PendingSubtitle(destination, it) }
                    error = retry?.message
                    reading = target != null
                }
            }
        } finally {
            if (session !== next) next.close()
        }
    }

    fun deleteConversation(record: VideoConversation, onDeleted: () -> Unit) {
        val storage = archive as? VideoConversationArchive ?: return
        if (loading || deleting) return
        val page = session?.page?.takeIf { it.video.clipKey == record.clip }
        val chat = page?.chats?.get(record.track)
        if (chat != null && (chat.summarizing || chat.translation.running)) {
            error = "当前字幕轨仍在生成总结或翻译，请完成或停止后再删除对话。"
            return
        }
        deleting = true
        error = null
        scope.launch {
            try {
                if (record.deleteFrom(storage, page, drafts)) {
                    tasks?.forgetVideoChat(record.clip, record.track)
                    if (page != null && session?.page === page && page.tracks[page.active].code == record.track) back()
                    archive.refresh()
                    onDeleted()
                } else {
                    error = "未能删除这条视频对话，请刷新历史记录后重试。"
                }
            } finally {
                deleting = false
            }
        }
    }

    fun forgetVideo(clip: String) {
        if (session?.video?.clipKey == clip) close()
        linked?.takeIf { it.key == clip }?.session?.reader?.stop()
        drafts.forget(clip)
        tasks?.forgetTask(clip)
    }

    fun resume(visit: ReaderVisit? = null) {
        if (loading || deleting) return
        val current = session ?: return
        val page = current.page ?: return
        leaveArticle()
        current.enter(page.video, archive, visit)
        reading = true
    }

    fun back() {
        if (archive == null) return close()
        leaveArticle()
        reading = false
    }

    fun cancel() {
        when {
            progress != null -> session?.reader?.stop()
            session?.page == null -> close()
            else -> {
                if (loading) {
                    request?.cancel()
                    request = null
                    loading = false
                }
                pending = null
                error = null
            }
        }
    }

    fun close() {
        request?.cancel()
        request = null
        leaveArticle()
        session?.close()
        session = null
        pending = null
        progress = null
        preview = null
        reading = false
        loading = false
        error = null
    }
}
