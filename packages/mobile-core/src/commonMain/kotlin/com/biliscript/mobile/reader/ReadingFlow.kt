package com.biliscript.mobile.reader

import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

internal data class SubtitleAvailability(
    val noSubtitleReason: String?,
    val subtitleFetchState: String?,
    val hasCues: Boolean,
    val asrEligible: Boolean,
    val loggedIn: Boolean,
    val loading: Boolean = false,
    val transcribing: Boolean = false
) {
    val fetchFailed: Boolean get() = subtitleFetchState == "error" && !hasCues
    val loginRequired: Boolean
        get() = noSubtitleReason?.trim() == "bili-login-required" || subtitleFetchState == "bili-login-required"
    val showLoginAction: Boolean get() = loginRequired && !loading && !transcribing
    val offerRecognition: Boolean get() = asrEligible && !transcribing && !loading && !fetchFailed && !hasCues
    val retryFetch: Boolean get() = fetchFailed && !loading && !(loginRequired && loggedIn)
    val recoverable: Boolean get() = offerRecognition || showLoginAction || retryFetch
}

internal fun shouldAutoTranscribe(
    offerRecognition: Boolean,
    showLoginAction: Boolean,
    hasRecognitionService: Boolean
): Boolean = offerRecognition && !showLoginAction && hasRecognitionService

internal fun shouldAutoTranscribe(
    availability: SubtitleAvailability?,
    hasRecognitionService: Boolean
): Boolean = availability != null && shouldAutoTranscribe(
    offerRecognition = availability.offerRecognition,
    showLoginAction = availability.showLoginAction,
    hasRecognitionService = hasRecognitionService
)

internal open class ReadingSubtitleUnavailable(
    override val message: String,
    val asrEligible: Boolean = false,
    val reason: String? = null,
    val fetchState: String? = null
) : Exception(message) {
    fun availability(loggedIn: Boolean, loading: Boolean = false, transcribing: Boolean = false) =
        SubtitleAvailability(
            noSubtitleReason = reason,
            subtitleFetchState = fetchState,
            hasCues = false,
            asrEligible = asrEligible,
            loggedIn = loggedIn,
            loading = loading,
            transcribing = transcribing
        )
}

internal data class TrackSnapshot(
    val code: String,
    val cueStarts: List<Double>
)

internal class TrackPositionTracker(
    private val archive: ReadingArchive?,
    val clipKey: String,
    private val title: String,
    private val author: String,
    private val url: String,
    private val coverUrl: String,
    requestedTrack: String? = null,
    private val onPositionChanged: (trackCode: String, cueIndex: Int) -> Unit = { _, _ -> }
) {
    private val positions: MutableMap<String, Double> = parsePositions(recordVisit()).toMutableMap()
    val opensConversation: Boolean = requestedTrack != null
    val preferredTrack: String? = requestedTrack ?: positions.keys.firstOrNull()
    var currentTrack: String? = null
        private set

    fun recordVisit(): String? = archive?.visit(clipKey, title, author, url, coverUrl)

    fun savedTime(trackCode: String): Double? = positions[trackCode]

    fun selectedIndex(trackCode: String, cueStarts: List<Double>): Int {
        if (cueStarts.isEmpty()) return 0
        val time = positions[trackCode] ?: return 0
        return cueStarts.indexOfLast { it <= time }.coerceAtLeast(0)
    }

    fun activate(trackCode: String, cueStarts: List<Double>) {
        currentTrack = trackCode
        // 切轨只更新最近使用顺序，缺段时保留原始进度。
        val time = positions[trackCode] ?: cueStarts.firstOrNull()
        if (time != null) archive?.select(clipKey, trackCode, time)
        onPositionChanged(trackCode, selectedIndex(trackCode, cueStarts))
    }

    fun select(trackCode: String, cueStarts: List<Double>, index: Int) {
        val time = cueStarts.getOrNull(index) ?: return
        currentTrack = trackCode
        positions[trackCode] = time
        archive?.select(clipKey, trackCode, time)
        onPositionChanged(trackCode, index)
    }

    companion object {
        internal fun parsePositions(data: String?): Map<String, Double> {
            if (data.isNullOrBlank()) return emptyMap()
            return runCatching {
                Json.parseToJsonElement(data).jsonArray.associate { item ->
                    val obj = item.jsonObject
                    obj.getValue("track").jsonPrimitive.content to obj.getValue("seconds").jsonPrimitive.double
                }
            }.getOrDefault(emptyMap())
        }
    }
}

internal interface ActiveSessionTask {
    val identity: Any?
    fun stop()
    suspend fun join()
}

internal class SwitchConfirmationPrompt(
    val message: String,
    private val answer: CompletableDeferred<Boolean> = CompletableDeferred()
) {
    fun confirm() {
        answer.complete(true)
    }

    fun dismiss() {
        answer.complete(false)
    }

    internal suspend fun await(): Boolean = answer.await()
}

internal class SessionSwitchCoordinator(
    private val onConfirmationChanged: (SwitchConfirmationPrompt?) -> Unit = {}
) {
    private val _confirmation = MutableStateFlow<SwitchConfirmationPrompt?>(null)
    val confirmation: StateFlow<SwitchConfirmationPrompt?> = _confirmation.asStateFlow()
    val confirming: Boolean get() = _confirmation.value != null

    fun confirm() {
        _confirmation.value?.confirm()
    }

    fun dismiss() {
        _confirmation.value?.dismiss()
    }

    suspend fun <T> open(
        destination: VideoOpenMode,
        current: () -> Boolean,
        activeTask: () -> ActiveSessionTask?,
        prepare: suspend () -> T?,
        activate: (T?) -> Unit
    ): Boolean {
        val target = prepare()
        currentCoroutineContext().ensureActive()
        if (!current()) return false
        if (target == null || destination == VideoOpenMode.READER) {
            val active = activeTask()
            if (active != null && !stopAfterConfirmation(active, activeTask, current, target == null)) {
                return false
            }
            currentCoroutineContext().ensureActive()
            if (!current() || activeTask() != null) return false
        }
        activate(target)
        return true
    }

    private suspend fun stopAfterConfirmation(
        initial: ActiveSessionTask,
        activeTask: () -> ActiveSessionTask?,
        current: () -> Boolean,
        unavailable: Boolean
    ): Boolean {
        if (initial.identity == null) return false
        val message = if (unavailable) "目标视频暂无可用字幕。切换会停止当前视频的任务。"
        else "当前视频的任务还在进行。切换会停止此任务。"
        val prompt = SwitchConfirmationPrompt(message)
        if (!_confirmation.compareAndSet(null, prompt)) return false
        onConfirmationChanged(prompt)
        try {
            if (!prompt.await() || !current()) return false
            // 上一条回答结束时，队列可能已在同一条字幕轨启动下一次请求。
            val latest = activeTask()
            if (latest == null) return true
            if (latest.identity !== initial.identity) return false
            latest.stop()
            latest.join()
            return true
        } finally {
            if (_confirmation.compareAndSet(prompt, null)) onConfirmationChanged(null)
        }
    }
}

internal class LinkedTranscriptionCoordinator {
    private class InFlight(
        val key: String,
        val cancel: () -> Unit,
        val onRefresh: () -> Unit
    ) {
        val result = CompletableDeferred<String?>()
    }

    internal sealed interface Turn {
        data class Resolved(val data: String?) : Turn
        data object Ready : Turn
    }

    private var active: InFlight? = null

    suspend fun awaitIfInFlight(key: String): String? =
        active?.takeIf { it.key == key }?.result?.await()

    fun stopIfRunning(key: String? = null) {
        val running = active ?: return
        if (key == null || running.key == key) running.cancel()
    }

    fun refresh() {
        active?.onRefresh?.invoke()
    }

    suspend fun awaitTurn(key: String, stop: Deferred<*>): Turn {
        // 同一分 P 只上传一次。等待者取消时保留发起方的任务。
        while (true) {
            val previous = active ?: break
            val result = select {
                stop.onAwait { null }
                previous.result.onAwait { it }
            }
            if (stop.isCompleted || key == previous.key) return Turn.Resolved(result)
        }
        return if (stop.isCompleted) Turn.Resolved(null) else Turn.Ready
    }

    suspend fun runActive(
        key: String,
        onCancel: () -> Unit,
        onRefresh: () -> Unit = {},
        execute: suspend () -> String?
    ): String? {
        val running = InFlight(key, onCancel, onRefresh)
        active = running
        var data: String? = null
        return try {
            data = execute()
            data
        } finally {
            if (active === running) active = null
            running.result.complete(data)
        }
    }
}

internal interface ReadingClip {
    val clipKey: String
    val title: String
    val author: String
    val url: String
    val coverUrl: String
    val pageIndex: Int
    val pages: List<VideoPageItem>
    val tracks: List<TrackSnapshot>
    fun summaryText(): String
}

internal interface ReadingSession {
    val link: String?
    val clipKey: String
    val sample: Boolean
    val entered: Boolean
    val video: ReadingClip?
    val transcriptionData: String?
    fun matches(target: String?, permit: Any?): Boolean
    fun reloadServices()
    fun stopIfRecognitionChanged()
    suspend fun resolveRedirect(): Any? = null
    suspend fun prepare(readCachedTranscript: suspend (String) -> String?): ReadingClip
    fun enter(clip: ReadingClip, tracker: TrackPositionTracker, visit: ReadingVisitRequest?)
    fun activeTask(): ActiveSessionTask?
    fun stop()
    fun close()
}

internal interface ReadingFlowHost {
    val archive: VideoArchive?
    fun normalizeLink(input: String): String?
    fun currentPermit(link: String?): Any?
    fun defaultOpenMode(): VideoOpenMode
    fun hasRecognitionService(): Boolean
    fun createSession(link: String?, permit: Any?): ReadingSession
    fun copySummary(text: String)
    fun shareSummary(text: String)
    fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode)
    fun onBeforeOpen() {}
    fun onRedirected(target: Any) {}
    fun onForgetVideo(clipKey: String) {}
}

internal data class ReadingVisitRequest(
    val track: String? = null,
    val payload: Any? = null
)

internal data class PendingSubtitleState(
    val destination: VideoOpenMode,
    val cause: ReadingSubtitleUnavailable
)

internal data class ReadingFlowState(
    val session: ReadingSession? = null,
    val opening: VideoOpenMode = VideoOpenMode.READER,
    val reading: Boolean = false,
    val loading: Boolean = false,
    val deleting: Boolean = false,
    val error: String? = null,
    val pending: PendingSubtitleState? = null,
    val progress: String? = null,
    val activeTrack: String? = null,
    val selectedCueIndex: Int = 0,
    val switchPrompt: SwitchConfirmationPrompt? = null
) {
    val activeClip: ReadingClip? get() = session?.video
    val transcriptionDestination: VideoOpenMode? get() = if (progress != null) pending?.destination else null
    val confirmingSwitch: Boolean get() = switchPrompt != null
    val switchConfirmationMessage: String? get() = switchPrompt?.message

    fun subtitleAvailability(loggedIn: Boolean): SubtitleAvailability? {
        if (loading) return null
        val pendingCause = pending?.cause ?: return null
        return pendingCause.availability(
            loggedIn = loggedIn,
            loading = false,
            transcribing = progress != null
        )
    }
}

internal class ReadingFlow(
    private val host: ReadingFlowHost,
    private val scope: CoroutineScope,
    private val onStateChanged: (ReadingFlowState) -> Unit = {}
) {
    internal enum class TranscriptionOutcome { DONE, CANCELLED, FAILED }

    private val _state = MutableStateFlow(
        ReadingFlowState(
            opening = if (host.archive == null) VideoOpenMode.READER else host.defaultOpenMode()
        )
    )
    val state: StateFlow<ReadingFlowState> = _state.asStateFlow()

    val switch = SessionSwitchCoordinator { prompt ->
        updateState { it.copy(switchPrompt = prompt) }
    }
    val linked = LinkedTranscriptionCoordinator()

    private var tracker: TrackPositionTracker? = null
    private var requestedVisit: ReadingVisitRequest? = null
    private var request: Job? = null

    private fun updateState(transform: (ReadingFlowState) -> ReadingFlowState) {
        val next = _state.updateAndGet(transform)
        onStateChanged(next)
    }

    fun subtitleAvailability(loggedIn: Boolean = host.currentPermit(_state.value.session?.link) != null): SubtitleAvailability? =
        _state.value.subtitleAvailability(loggedIn)

    val canTranscribe: Boolean get() = subtitleAvailability()?.offerRecognition == true

    fun refreshModel() {
        if (host.archive != null) {
            updateState { it.copy(opening = host.defaultOpenMode()) }
        }
        linked.refresh()
        val current = _state.value.session ?: return
        current.reloadServices()
        current.stopIfRecognitionChanged()
    }

    suspend fun readCachedTranscript(key: String): String? =
        host.archive?.readTranscription(key) ?: linked.awaitIfInFlight(key)

    suspend fun <T> runLinkedTranscription(
        key: String,
        stop: Deferred<*>,
        prepare: () -> T,
        onCancel: (T) -> Unit,
        onRefresh: (T) -> Unit = {},
        onCleanup: (T) -> Unit = {},
        execute: suspend (T) -> String?
    ): String? {
        when (val turn = linked.awaitTurn(key, stop)) {
            is LinkedTranscriptionCoordinator.Turn.Resolved -> return turn.data
            LinkedTranscriptionCoordinator.Turn.Ready -> Unit
        }
        val current = _state.value.session?.takeIf { it.clipKey == key }
        val activeRequest = request
        if (current != null && _state.value.progress != null && activeRequest != null) {
            return select {
                stop.onAwait { null }
                activeRequest.onJoin { current.transcriptionData }
            }
        }
        current?.transcriptionData?.let { return it }
        val handle = prepare()
        return try {
            linked.runActive(
                key = key,
                onCancel = { onCancel(handle) },
                onRefresh = { onRefresh(handle) }
            ) {
                execute(handle)
            }
        } finally {
            onCleanup(handle)
        }
    }

    fun open(input: String?, destination: VideoOpenMode?, visit: ReadingVisitRequest? = null): Job? {
        val current = _state.value
        if (current.loading || current.deleting) return null
        val link = input?.let(host::normalizeLink)
        if (input != null && link == null) {
            cancel()
            updateState { it.copy(error = "请粘贴有效的 B 站视频链接、视频编号或图文链接。") }
            return null
        }
        host.onBeforeOpen()
        return load(link, destination, visit)
    }

    fun retrySubtitles(): Job? {
        val current = _state.value
        val retry = current.pending ?: return null
        if (current.loading || current.deleting) return null
        val link = current.session?.link ?: return null
        return load(link, retry.destination, requestedVisit)
    }

    private fun load(link: String?, destination: VideoOpenMode?, visit: ReadingVisitRequest?): Job {
        val permit = link?.let(host::currentPermit)
        val previous = _state.value.session?.takeUnless { it.matches(link, permit) }
        if (previous != null && (!previous.entered || destination == null)) close()
        updateState { it.copy(error = null, loading = true) }
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val operation = coroutineContext.job
            var finished = false
            try {
                if (previous?.entered == true && destination != null) {
                    replace(previous, link, permit, destination, visit) { request === operation }
                } else {
                    val current = _state.value.session ?: host.createSession(link, permit).also { created ->
                        updateState { it.copy(session = created) }
                    }
                    refreshModel()
                    updateState { it.copy(pending = null) }
                    requestedVisit = visit
                    val redirected = current.resolveRedirect()
                    if (request !== operation) return@launch
                    if (redirected != null) {
                        current.close()
                        updateState { it.copy(session = null) }
                        host.onRedirected(redirected)
                        return@launch
                    }
                    val clip = current.prepare(::readCachedTranscript)
                    if (request === operation && destination != null) present(destination, clip)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ReadingSubtitleUnavailable) {
                if (request !== operation) return@launch
                updateState { state ->
                    val nextPending = if (state.session?.entered != true && destination != null && host.archive != null) {
                        PendingSubtitleState(destination, e)
                    } else {
                        state.pending
                    }
                    state.copy(pending = nextPending, error = e.message)
                }
            } catch (_: Exception) {
                if (request === operation) {
                    updateState { it.copy(error = "无法读取 B 站内容，请检查链接、访问权限和网络后重试。") }
                }
            } finally {
                if (request === operation) {
                    request = null
                    updateState { it.copy(loading = false) }
                    finished = true
                }
            }
            if (finished) maybeAutoTranscribe()
        }
        request = job
        job.start()
        return job
    }

    fun startTranscription(
        initialProgress: String = "正在获取音轨…",
        run: suspend (session: ReadingSession, setProgress: (String?) -> Unit) -> ReadingClip?,
        onFinished: (session: ReadingSession, destination: VideoOpenMode, outcome: TranscriptionOutcome) -> Unit = { _, _, _ -> }
    ): Job? {
        val currentState = _state.value
        val current = currentState.session ?: return null
        val destination = currentState.pending?.destination ?: return null
        if (!canTranscribe || currentState.loading || host.archive == null) return null
        updateState { it.copy(loading = true, progress = initialProgress, error = null) }
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val operation = coroutineContext.job
            var outcome = TranscriptionOutcome.CANCELLED
            try {
                val clip = run(current) { message ->
                    if (_state.value.session === current) {
                        updateState { it.copy(progress = message) }
                    }
                }
                if (_state.value.session !== current) return@launch
                if (clip == null) {
                    updateState { it.copy(error = "已停止转写。") }
                } else {
                    updateState { it.copy(progress = null) }
                    outcome = if (present(destination, clip)) {
                        TranscriptionOutcome.DONE
                    } else {
                        TranscriptionOutcome.FAILED
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ReadingSubtitleUnavailable) {
                outcome = TranscriptionOutcome.FAILED
                if (_state.value.session === current) {
                    updateState { it.copy(error = e.message) }
                }
            } catch (_: Exception) {
                outcome = TranscriptionOutcome.FAILED
                if (_state.value.session === current) {
                    updateState { it.copy(error = "转写失败，请检查网络和语音模型后重试。") }
                }
            } finally {
                if (request === operation) request = null
                if (_state.value.session === current) {
                    updateState { it.copy(progress = null, loading = false) }
                }
                onFinished(current, destination, outcome)
            }
        }
        request = job
        job.start()
        return job
    }

    suspend fun selectPage(page: VideoPageItem): Boolean {
        val current = _state.value
        val previous = checkNotNull(current.session)
        val video = checkNotNull(previous.video)
        // 选集参数来自 worker 的当前快照，包含番剧和课程的内部单集标识。
        require(page in video.pages && page.input.isNotBlank())
        if (current.loading || current.deleting || !current.reading || page.pageIndex == video.pageIndex) {
            return false
        }
        replace(previous, page.input, host.currentPermit(page.input), VideoOpenMode.READER, null) {
            val snapshot = _state.value
            snapshot.reading && !snapshot.loading && !snapshot.deleting
        }
        val switched = _state.value.session !== previous
        if (switched && !_state.value.loading) maybeAutoTranscribe()
        return switched
    }

    suspend fun openPartHit(target: PartSearchTarget): Boolean {
        val current = _state.value
        val previous = current.session ?: return false
        if (!current.reading || current.loading || current.deleting) return false
        if (current.activeClip?.clipKey != target.clipKey) {
            replace(previous, target.url, host.currentPermit(target.url), VideoOpenMode.READER, null, target) {
                val state = _state.value
                state.reading && !state.loading && !state.deleting
            }
            if (_state.value.session === previous) return false
        }
        val state = _state.value
        val clip = state.activeClip?.takeIf { it.clipKey == target.clipKey } ?: return false
        val tracks = clip.tracks.filter { it.cueStarts.isNotEmpty() }
        val track = tracks.firstOrNull { it.code == state.activeTrack } ?: tracks.firstOrNull() ?: return false
        val index = track.cueStarts.indexOfLast { it <= target.seconds }.coerceAtLeast(0)
        tracker?.select(track.code, track.cueStarts, index)
        return true
    }

    private suspend fun replace(
        previous: ReadingSession,
        link: String?,
        permit: Any?,
        destination: VideoOpenMode,
        visit: ReadingVisitRequest?,
        hit: PartSearchTarget? = null,
        current: () -> Boolean
    ) {
        val next = host.createSession(link, permit)
        try {
            val redirected = next.resolveRedirect()
            if (redirected != null) {
                if (_state.value.session === previous && current()) {
                    host.onRedirected(redirected)
                    updateState { it.copy(reading = false) }
                }
                return
            }
            var retry: ReadingSubtitleUnavailable? = null
            switch.open(
                destination = destination,
                current = {
                    _state.value.session === previous && current() &&
                        (link == null || permit === host.currentPermit(link))
                },
                activeTask = { previous.activeTask() },
                prepare = {
                    try {
                        val clip = next.prepare(::readCachedTranscript)
                        if (hit != null && (clip.clipKey != hit.clipKey || clip.pageIndex != hit.pageIndex)) {
                            throw ReadingSubtitleUnavailable("分 P 目录已变化，请重新搜索。")
                        }
                        clip
                    } catch (e: ReadingSubtitleUnavailable) {
                        if (hit != null) throw e
                        val access = e.availability(loggedIn = permit != null)
                        if (host.archive == null || !access.recoverable) throw e
                        retry = e
                        null
                    }
                }
            ) { target ->
                if (target != null && destination != VideoOpenMode.READER) {
                    present(destination, target)
                } else {
                    next.reloadServices()
                    tracker = null
                    requestedVisit = visit
                    val entered = if (target != null) enterSessionData(next, target, visit) else null
                    updateState {
                        it.copy(
                            session = next,
                            pending = retry?.let { cause -> PendingSubtitleState(destination, cause) },
                            error = retry?.message,
                            reading = target != null,
                            activeTrack = entered?.first,
                            selectedCueIndex = entered?.second ?: 0
                        )
                    }
                    previous.close()
                }
            }
        } finally {
            if (_state.value.session !== next) next.close()
        }
    }

    fun selectTrack(trackCode: String) {
        val clip = _state.value.activeClip ?: return
        val track = clip.tracks.firstOrNull { it.code == trackCode } ?: return
        val activeTracker = tracker ?: return
        activeTracker.activate(track.code, track.cueStarts)
    }

    fun selectCue(index: Int) {
        val current = _state.value
        val clip = current.activeClip ?: return
        val trackCode = current.activeTrack ?: return
        val track = clip.tracks.firstOrNull { it.code == trackCode } ?: return
        if (index !in track.cueStarts.indices) return
        tracker?.select(track.code, track.cueStarts, index)
    }

    fun confirmSwitch() = switch.confirm()

    fun dismissSwitch() = switch.dismiss()

    private fun present(destination: VideoOpenMode, clip: ReadingClip): Boolean {
        return when (destination) {
            VideoOpenMode.READER -> {
                val active = checkNotNull(_state.value.session)
                val entered = enterSessionData(active, clip, requestedVisit)
                updateState {
                    it.copy(
                        pending = null,
                        reading = true,
                        activeTrack = entered.first,
                        selectedCueIndex = entered.second
                    )
                }
                true
            }
            VideoOpenMode.COPY -> {
                updateState { it.copy(pending = null) }
                host.copySummary(clip.summaryText())
                true
            }
            VideoOpenMode.SHARE -> {
                updateState { it.copy(pending = null) }
                try {
                    host.shareSummary(clip.summaryText())
                    true
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    updateState { it.copy(error = "无法调起系统分享，请稍后重试。") }
                    false
                }
            }
        }
    }

    private fun enterSessionData(
        session: ReadingSession,
        clip: ReadingClip,
        visit: ReadingVisitRequest?
    ): Pair<String?, Int> {
        val current = _state.value
        val existing = tracker?.takeIf { session.entered && it.clipKey == clip.clipKey }
        val activeTracker = if (existing != null) {
            existing.recordVisit()
            existing
        } else {
            val archive = host.archive?.takeUnless { session.sample }
            val created = TrackPositionTracker(
                archive = archive,
                clipKey = clip.clipKey,
                title = clip.title,
                author = clip.author,
                url = clip.url,
                coverUrl = clip.coverUrl,
                requestedTrack = visit?.track,
                onPositionChanged = { trackCode, cueIndex ->
                    updateState { state ->
                        if (state.session === session &&
                            state.activeClip?.clipKey == clip.clipKey &&
                            (state.activeTrack != trackCode || state.selectedCueIndex != cueIndex)
                        ) {
                            state.copy(activeTrack = trackCode, selectedCueIndex = cueIndex)
                        } else {
                            state
                        }
                    }
                }
            ).also { tracker = it }
            if (archive != null) {
                session.transcriptionData?.let { data -> archive.cacheTranscription(clip.clipKey, data) }
            }
            created
        }
        session.enter(clip, activeTracker, visit)
        val preferred = if (existing != null) {
            visit?.track ?: current.activeTrack ?: activeTracker.currentTrack ?: activeTracker.preferredTrack
        } else {
            visit?.track ?: activeTracker.preferredTrack
        }
        val selectedTrack = clip.tracks.firstOrNull { it.code == preferred } ?: clip.tracks.firstOrNull()
        val cueIndex = selectedTrack?.let { activeTracker.selectedIndex(it.code, it.cueStarts) } ?: 0
        return selectedTrack?.code to cueIndex
    }

    private fun maybeAutoTranscribe() {
        val current = _state.value
        val pending = current.pending ?: return
        val session = current.session ?: return
        if (!shouldAutoTranscribe(subtitleAvailability(), host.hasRecognitionService())) return
        host.onAutoTranscribe(session, pending.destination)
    }

    fun setDeleting(deleting: Boolean) {
        updateState { it.copy(deleting = deleting) }
    }

    fun setError(error: String?) {
        updateState { it.copy(error = error) }
    }

    fun forgetVideo(clipKey: String) {
        if (_state.value.session?.video?.clipKey == clipKey) close()
        linked.stopIfRunning(clipKey)
        host.onForgetVideo(clipKey)
    }

    fun resume(visit: ReadingVisitRequest? = null) {
        val current = _state.value
        if (current.loading || current.deleting) return
        val session = current.session ?: return
        val clip = session.video ?: return
        if (!session.entered) return
        val entered = enterSessionData(session, clip, visit)
        updateState {
            it.copy(
                reading = true,
                activeTrack = entered.first,
                selectedCueIndex = entered.second
            )
        }
    }

    fun back() {
        if (host.archive == null) close() else updateState { it.copy(reading = false) }
    }

    fun cancel() {
        val current = _state.value
        when {
            current.progress != null -> current.session?.stop()
            current.session?.entered != true -> close()
            else -> {
                if (current.loading) {
                    request?.cancel()
                    request = null
                }
                updateState { it.copy(loading = false, pending = null, error = null) }
            }
        }
    }

    fun close() {
        request?.cancel()
        request = null
        _state.value.session?.close()
        tracker = null
        requestedVisit = null
        updateState {
            it.copy(
                session = null,
                pending = null,
                progress = null,
                reading = false,
                loading = false,
                error = null,
                activeTrack = null,
                selectedCueIndex = 0
            )
        }
    }
}
