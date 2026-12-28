package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.runtime.*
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

    suspend fun prepare(transcript: suspend (String) -> String?): Video {
        video?.let { return it }
        val publicVideo = try {
            reader.open()
        } catch (e: SubtitleUnavailable) {
            if (!e.asrEligible) throw e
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
        val result = restored ?: publicVideo ?: throw SubtitleUnavailable("当前分 P 暂无可用的公开字幕。", true)
        video = result
        return result
    }

    suspend fun transcribe(
        snapshot: RecognitionSnapshot, audio: AudioSource, archive: VideoArchive, notify: (String) -> Unit
    ): Video? = withRecognition(snapshot, audio) {
        reader.transcribe(snapshot, archive, notify)?.also { video = it }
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
    private val drafts = ReaderDrafts()
    private var requestedTrack: String? = null
    private var request: Job? = null
    private class LinkedTranscription(val key: String, val session: VideoSession) {
        val result = CompletableDeferred<String?>()
    }
    private var linked: LinkedTranscription? = null
    private var pending by mutableStateOf<VideoOpenMode?>(null)
    val canTranscribe get() = pending != null && archive != null
    var progress by mutableStateOf<String?>(null)
        private set

    private fun VideoSession.reloadServices() {
        if (archive != null) reader.chatSettings = appleChatSettings()
        if (reader.sample) return
        reader.taskHost = tasks
        reader.accountLibrary = { account?.library }
        reader.chatTranscript = ::chatTranscript
        val saved = entry.models(false).readModels()
        configure(saved, archive?.let { appleSubtitlePreferences(saved) })
    }

    fun refreshModel() {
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
        val permit = link?.let { account?.videoSession() }
        if (session?.matches(link, permit) == false) close()
        val current = session ?: VideoSession(link, scope, drafts, permit).also { session = it }
        refreshModel()
        pending = null
        requestedTrack = track
        error = null
        loading = true
        request = scope.launch {
            try {
                val clip = current.prepare(::readingTranscript)
                if (session === current && destination != null) present(destination, clip)
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                if (e.asrEligible && archive != null) pending = destination
                error = e.message
            } catch (_: Exception) {
                error = "无法读取视频，请检查链接和网络后重试。"
            } finally {
                if (session === current) loading = false
            }
            if (session === current) autoTranscribe()
        }
    }

    private fun autoTranscribe() {
        if (!canTranscribe) return
        val snapshot = entry.recognitionSnapshot()
        if (snapshot.service != null) startTranscription(snapshot)
    }

    fun transcribe(service: ChatModel) {
        val confirmed = entry.recognitionSnapshot(service, paidConfirmed = true)
        if (!confirmed.matches(entry.recognitionSnapshot())) {
            error = "语音服务已变化，请重新确认转写。"
            return
        }
        startTranscription(confirmed)
    }

    private fun startTranscription(confirmed: RecognitionSnapshot) {
        val current = session ?: return
        val destination = pending ?: return
        if (loading || archive == null) return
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
                error = e.message
            } catch (_: Exception) {
                outcome = TaskOutcome.FAILED
                error = "转写失败，请检查网络和语音模型后重试。"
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
        if (loading || !reading || page.pageIndex == video.pageIndex) return
        val next = VideoSession(page.input, scope, drafts, account?.videoSession())
        try {
            val target = try {
                next.prepare(::readingTranscript)
            } catch (e: SubtitleUnavailable) {
                if (!e.asrEligible || archive == null) throw e
                null
            }
            currentCoroutineContext().ensureActive()
            if (session !== previous || !reading) return
            next.reloadServices()
            if (target != null) next.enter(target, archive, track = null)
            session = next
            previous.close()
            requestedTrack = null
            if (target == null) {
                pending = VideoOpenMode.READER
                error = "所选分 P 暂无公开字幕。"
                reading = false
                autoTranscribe()
            }
        } finally {
            if (session !== next) next.close()
        }
    }

    fun deleteConversation(record: VideoConversation, onDeleted: () -> Unit) {
        val storage = archive as? VideoConversationArchive ?: return
        if (loading || deleting || reading) return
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
            loading || session?.page == null -> close()
            else -> {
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
