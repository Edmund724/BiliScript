package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.runtime.*
import com.biliscript.mobile.reader.SubtitleAccess
import com.biliscript.mobile.reader.VideoPageItem
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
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

    suspend fun prepare(archive: VideoArchive?): Video {
        video?.let { return it }
        var unavailable: SubtitleUnavailable? = null
        val publicVideo = try {
            reader.open()
        } catch (e: SubtitleUnavailable) {
            if (!e.asrEligible) throw e
            unavailable = e
            null
        }
        val cached = if (reader.sample) null else archive?.readTranscription(reader.clipKey)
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
        snapshot: RecognitionSnapshot, audio: AudioSource, archive: VideoArchive, notify: (String) -> Unit
    ): Video? {
        check(source is PublicVideo && source.transcription == null)
        source.transcription = Transcription(snapshot, audio)
        try {
            return source.withRecognition(snapshot) {
                reader.transcribe(snapshot, archive, notify)?.also {
                    authorization?.checkActive()
                    video = it
                }
            }
        } finally {
            audio.close()
            source.transcription = null
        }
    }

    fun matches(target: String?, permit: BiliRequestSession?) =
        authorization === permit && (link == target || link != null && target != null && video?.url == target)

    fun enter(clip: Video, archive: VideoArchive?, track: String?) {
        val existing = page
        if (existing != null) {
            existing.reading?.recordVisit()
            if (track != null) {
                existing.pendingTrack = track
                existing.showConversation = true
            }
            return
        }
        val reading = if (archive == null || reader.sample) null else {
            ReadingState(archive, clip, track).also {
                reader.transcription?.let { data -> archive.cacheTranscription(clip.clipKey, data) }
            }
        }
        if (reading != null) reader.translations = TranslationStore(checkNotNull(archive), clip.clipKey, ::saveAppleTranslationLanguage)
        page = ReaderSessionState(clip, reading, scope, if (reading != null) drafts else null)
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
    private var requestedTrack: String? = null
    private var request: Job? = null
    private class PendingSubtitle(val destination: VideoOpenMode, val cause: SubtitleUnavailable)
    private var pending by mutableStateOf<PendingSubtitle?>(null)
    val subtitleAccess: SubtitleAccess? get() = if (loading) null else
        pending?.cause?.access(loggedIn = account?.videoSession() != null)
    val canTranscribe get() = subtitleAccess?.offerRecognition == true
    var progress by mutableStateOf<String?>(null)
        private set

    private fun VideoSession.reloadServices() {
        if (archive != null) reader.chatSettings = appleChatSettings()
        if (reader.sample) return
        reader.taskHost = tasks
        reader.accountLibrary = { account?.library }
        val saved = entry.models(false).readModels()
        configure(saved, archive?.let { appleSubtitlePreferences(saved) })
    }

    fun refreshModel() {
        if (archive != null) opening = appleVideoOpenMode()
        val current = session ?: return
        current.reloadServices()
        val snapshot = (current.source as? PublicVideo)?.transcription?.snapshot ?: return
        if (!snapshot.matches(entry.recognitionSnapshot())) current.reader.stop()
    }

    private fun present(destination: VideoOpenMode, clip: Video) {
        pending = null
        when (destination) {
            VideoOpenMode.READER -> {
                checkNotNull(session).enter(clip, archive, requestedTrack)
                reading = true
            }
            VideoOpenMode.COPY -> copySummary(clip.summaryText(clip.tracks.first()))
            VideoOpenMode.SHARE -> share(clip.summaryText(clip.tracks.first()))
        }
    }

    fun open(input: String?, destination: VideoOpenMode?, track: String? = null) {
        if (loading || deleting) return
        val link = input?.let(entry::normalizeLink)
        if (input != null && link == null) {
            cancel()
            error = "请粘贴有效的 B 站视频链接或视频编号。"
            return
        }
        load(link, destination, track)
    }

    fun retrySubtitles() {
        val retry = pending ?: return
        if (loading || deleting) return
        // 分 P 可能是 worker 已校验的内部单集标识，只复用当前请求，重新取得账号权限。
        load(session?.link ?: return, retry.destination, requestedTrack)
    }

    private fun load(link: String?, destination: VideoOpenMode?, track: String?) {
        val permit = link?.let { account?.videoSession() }
        val previous = session?.takeUnless { it.matches(link, permit) }
        if (previous != null && (previous.page == null || destination == null)) close()
        error = null
        loading = true
        request = scope.launch(start = CoroutineStart.LAZY) {
            val operation = coroutineContext.job
            try {
                if (previous?.page != null && destination != null) {
                    replace(previous, link, permit, destination, track) { request === operation }
                    return@launch
                }
                val current = session ?: VideoSession(link, scope, drafts, permit).also { session = it }
                refreshModel()
                pending = null
                requestedTrack = track
                val clip = current.prepare(archive)
                if (request === operation && destination != null) present(destination, clip)
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                if (request !== operation) return@launch
                if (session?.page == null && destination != null && archive != null) {
                    pending = PendingSubtitle(destination, e)
                }
                error = e.message
            } catch (_: Exception) {
                if (request === operation) error = "无法读取视频，请检查链接和网络后重试。"
            } finally {
                if (request === operation) {
                    request = null
                    loading = false
                }
            }
        }
        request?.start()
    }

    fun transcribe(service: ChatModel) {
        val current = session ?: return
        val destination = pending?.destination ?: return
        if (!canTranscribe || archive == null) return
        val confirmed = entry.recognitionSnapshot(service, paidConfirmed = true)
        if (!confirmed.matches(entry.recognitionSnapshot())) {
            error = "语音服务已变化，请重新确认转写。"
            return
        }
        val lease = tasks?.beginTask(current.reader::stop)
        if (lease?.expired == true) {
            error = "请回到应用后重试转写。"
            return
        }
        loading = true
        progress = "正在获取音轨…"
        error = null
        request = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var outcome = TaskOutcome.CANCELLED
            val events = Channel<String>(Channel.CONFLATED)
            val reporter = launch { for (message in events) progress = message }
            try {
                val clip = current.transcribe(confirmed, entry.audioSource(), archive) { events.trySend(it) }
                if (session !== current) return@launch
                if (clip == null) error = "已停止转写。" else {
                    present(destination, clip)
                    outcome = TaskOutcome.DONE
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
                if (session === current) {
                    progress = null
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
    }

    private suspend fun replace(
        previous: VideoSession, link: String?, permit: BiliRequestSession?, destination: VideoOpenMode,
        track: String?, current: () -> Boolean
    ) {
        val next = VideoSession(link, scope, drafts, permit)
        try {
            var retry: SubtitleUnavailable? = null
            switch.open(
                checkNotNull(previous.page), destination,
                current = {
                    session === previous && current() && (link == null || permit === account?.videoSession())
                },
                prepare = {
                    try {
                        next.prepare(archive)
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
                    if (target != null) next.enter(target, archive, track)
                    session = next
                    previous.close()
                    requestedTrack = track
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
        drafts.forget(clip)
        tasks?.forgetTask(clip)
    }

    fun resume(track: String? = null) {
        if (loading || deleting) return
        val current = session ?: return
        val page = current.page ?: return
        current.enter(page.video, archive, track)
        reading = true
    }

    fun back() {
        if (archive == null) close() else reading = false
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
        session?.close()
        session = null
        pending = null
        progress = null
        reading = false
        loading = false
        error = null
    }
}
