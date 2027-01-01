@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.core.optFiniteDouble
import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.home.LibraryActions
import com.biliscript.mobile.home.ShelfItem
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

internal fun ConversationEntry.videoTopic() = checkNotNull(VideoTopic.parse(id)?.takeIf { it.clip == videoKey })

internal class ReaderTabRequest(val tab: String)

internal data class ReaderPage(
    val clip: PublicVideo, val track: VideoTrack, val index: Int, val marks: Set<Int>,
    val loadOfficialSummary: (suspend () -> OfficialSummary?)? = null,
    val sourceChapters: List<OverviewChapter> = emptyList(),
    val searchParts: (suspend (PartSearchRequest) -> List<PartSearchResult>)? = null,
    val partJump: ReaderJump? = null,
    val tabRequest: ReaderTabRequest? = null,
    val openOverview: Boolean = false
)

internal data class LibraryState(
    val items: List<ShelfItem> = emptyList(),
    val page: ReaderPage? = null,
    val article: MobileArticle? = null,
    val loading: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
    val transcription: HarmonyTranscriptionState? = null
)

internal sealed interface HarmonyContinuation {
    data class Question(val draft: ChatComposerDraft) : HarmonyContinuation
    data object Overview : HarmonyContinuation
    data class Delivery(val mode: VideoOpenMode) : HarmonyContinuation
}

private data class PendingHarmonyContinuation(
    val session: PublicReadingSession,
    val clipKey: String,
    val action: HarmonyContinuation,
    val expectedModel: HarmonyModelAuthority?
)

internal class ReadingController(
    override val archive: ArkVideoArchive,
    private val segments: COpaquePointer,
    private val fixture: Boolean,
    private val scope: CoroutineScope,
    private val settingsStore: HarmonyModelStore,
    private val asrStore: HarmonyAsrStore,
    private val biliAccount: HarmonyBiliAccount?,
    private val workerSource: () -> String?,
    chatReplay: Boolean,
    private val loopbackRoutes: Map<String, String> = emptyMap(),
    private val permitOverride: (() -> HarmonyBiliRequestSession?)? = null,
    private val onCopySummary: ((String) -> Unit)? = null,
    private val onShareSummary: ((String) -> Unit)? = null
) : ReadingFlowHost, AutoCloseable {
    private val vm = lazy { ReaderVm() }
    private val flow = ReadingFlow(this, scope)
    val chat = if (!fixture || chatReplay) HarmonyChat(
        scope = scope,
        archive = archive,
        store = settingsStore,
        workerSource = workerSource,
        replay = chatReplay,
        loopbackRoutes = if (loopbackRoutes.isNotEmpty()) loopbackRoutes else if (chatReplay) chatReplayRoutes else emptyMap(),
        onVideoTranscript = if (fixture) null else ::chatTranscript
    ) else null
    val analysis = if (fixture) null else HarmonyAnalysis(scope, archive, settingsStore, workerSource, loopbackRoutes)
    private var action: Job? = null
    private var activeTranscription: Job? = null
    private var completionJob: Job? = null
    private var pendingContinuation: PendingHarmonyContinuation? = null
    val state = MutableStateFlow(LibraryState(items = items()))
    val actions = LibraryActions(
        onToggleFavorite = { id -> edit { toggleFavorite(id) } },
        onRemoveRecent = { id -> edit { hideRecent(id) } },
        onDelete = { id -> edit {
            clearPendingContinuation(id)
            flow.forgetVideo(id)
            analysis?.forget(id)
            deleteVideo(id)
            if (error == null) chat?.forgetVideo(id)
        } }
    )

    override fun normalizeLink(input: String) = extractSharedBiliLink(input)?.takeIf {
        it.kind != SharedLinkKind.VIDEO
    }?.url ?: input.trim().takeIf(String::isNotEmpty)

    override fun onBeforeOpen() {
        pendingContinuation = null
        state.value = state.value.copy(article = null)
    }

    override fun onRedirected(target: Any) {
        pendingContinuation = null
        state.value = state.value.copy(page = null, article = target as MobileArticle)
    }

    override fun currentPermit(link: String?) = when {
        fixture -> null
        permitOverride != null -> permitOverride.invoke()
        else -> biliAccount?.videoSession()
    }
    val videoSession: HarmonyBiliRequestSession? get() = currentPermit(null)
    override fun defaultOpenMode() = settingsStore.readVideoOpenMode()
    override fun hasRecognitionService() = asrStore.readSnapshot().canAutoTranscribe
    override fun createSession(link: String?, permit: Any?) =
        PublicReadingSession(
            link = checkNotNull(link),
            vm = vm.value,
            segments = segments,
            fixture = fixture,
            scope = scope,
            archive = archive,
            workerSource = workerSource(),
            biliSession = permit as? HarmonyBiliRequestSession,
            loopbackRoutes = loopbackRoutes
        )

    override fun copySummary(text: String) {
        if (onCopySummary != null) {
            onCopySummary.invoke(text)
            state.value = state.value.copy(notice = "已复制完整字幕和提示词", error = null)
            return
        }
        scope.launch {
            val res = HarmonyHostBridge.copyText(text)
            state.value = state.value.copy(
                notice = if (res.ok) "已复制完整字幕和提示词" else null,
                error = if (res.ok) null else (res.error ?: "复制字幕失败")
            )
        }
    }

    override fun shareSummary(text: String) {
        if (onShareSummary != null) {
            onShareSummary.invoke(text)
            state.value = state.value.copy(notice = "分享面板已关闭", error = null)
            return
        }
        scope.launch {
            val res = if (text.length > 32_000) {
                HarmonyHostBridge.shareBytesAsTempFile(
                    fileName = "bilibili-subtitle-summary.txt",
                    bytes = text.encodeToByteArray(),
                    mime = "text/plain",
                    title = "完整字幕和提示词"
                )
            } else {
                HarmonyHostBridge.shareText(text, "完整字幕和提示词")
            }
            state.value = state.value.copy(
                notice = when {
                    res.cancelled -> "已取消系统分享"
                    res.ok -> "分享面板已关闭"
                    else -> null
                },
                error = if (res.ok) null else (res.error ?: "系统分享失败")
            )
        }
    }

    // 仅复制或分享字幕需要立即获取字幕时才按需自动转写；进入阅读页、切分 P 与自动概览均不触发转写。
    override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) {
        if (fixture || destination == VideoOpenMode.READER || !hasRecognitionService()) return
        if (flow.state.value.session !== session || flow.state.value.progress != null) return
        val publicSession = session as? PublicReadingSession ?: return
        launchPendingTranscription(publicSession, continuation = null)
    }

    private fun clearPendingContinuation(clipKey: String? = null) {
        val current = pendingContinuation ?: return
        if (clipKey == null || current.clipKey == clipKey) pendingContinuation = null
    }

    fun refreshServices(): Job = scope.launch {
        val pending = pendingContinuation
        if (pending != null && (!hasRecognitionService() || !matchesExpectedModel(pending.expectedModel))) {
            pendingContinuation = null
            if (flow.state.value.progress != null) flow.cancel()
        }
        flow.refreshModel()
    }

    suspend fun awaitIdle() {
        while (true) {
            val pendingAction = action
            val pendingAsr = activeTranscription
            val pendingCompletion = completionJob
            if (pendingAction == null && pendingAsr == null && pendingCompletion == null) return
            pendingAction?.join()
            pendingAsr?.join()
            pendingCompletion?.join()
        }
    }

    private fun activeModelAuthority(): HarmonyModelAuthority? {
        val selected = runCatching { settingsStore.readSnapshot().selected }.getOrNull() ?: return null
        return runCatching { settingsStore.authorityForSaved(selected.id) }.getOrNull()
    }

    private fun matchesExpectedModel(expected: HarmonyModelAuthority?): Boolean {
        if (expected == null) return true
        val current = activeModelAuthority() ?: return false
        return current.providerId == expected.providerId &&
            current.model == expected.model &&
            current.baseUrl == expected.baseUrl &&
            current.credentialRef == expected.credentialRef
    }

    private fun items() = archive.videos.map {
        ShelfItem(
            clipKey = it.clip, input = it.url, title = it.title, author = it.author,
            recent = it.recent, favorite = it.favorite, excerpt = it.preview, hasOverview = it.hasOverview
        )
    }

    private fun edit(write: VideoArchive.() -> Unit) {
        scope.launch {
            if (state.value.loading) return@launch
            try {
                archive.write()
                state.value = state.value.copy(items = items(), error = archive.error)
            } catch (_: Exception) {
                state.value = state.value.copy(error = "书架更新失败，请检查设备存储后重试。")
            }
        }
    }

    fun open(input: String, destination: VideoOpenMode = VideoOpenMode.READER): Job = load {
        flow.open(input, destination)?.join()
    }

    suspend fun videoConversations(keyword: String): List<ConversationEntry> {
        val storage = scope.coroutineContext.minusKey(Job)
        val rows = withContext(storage) {
            (chat?.videoRows() ?: archive.videoChatRows()).map { row ->
                ensureActive()
                val topic = checkNotNull(row.id.topic)
                ConversationEntry(
                    id = topic.id, videoKey = topic.clip, title = row.title, excerpt = row.preview,
                    contextTitle = listOf(row.author, topic.track).filter(String::isNotBlank).joinToString(" · "),
                    url = row.url, updatedAtMs = row.updatedAtMs, updatedLabel = harmonyLocalDate(row.updatedAtMs)
                )
            }
        }
        if (keyword.isEmpty() || rows.isEmpty()) return rows
        return withIsolatedJsvm(checkNotNull(workerSource()), "BiliScript-VideoSearch") { js ->
            searchVideoConversations(
                rows, keyword,
                read = { row ->
                    val topic = row.videoTopic()
                    withContext(storage) { chat?.videoNotes(topic) ?: archive.read(topic.clip, topic.storageTrack) }
                },
                evaluate = js::evaluateWorkerJson
            ) { row, excerpt ->
                row.copy(excerpt = excerpt, matchedQuery = keyword)
            }
        }
    }

    fun newVideoConversation(): Job = scope.launch {
        val page = state.value.page ?: return@launch
        chat?.newVideo(page)?.join()
        if (state.value.page === page) {
            state.value = state.value.copy(page = page.copy(tabRequest = ReaderTabRequest(READER_TAB_CHAT)))
        }
    }

    fun openVideoConversation(entry: ConversationEntry): Job {
        val topic = entry.videoTopic()
        return load(topic.track, allowAutomatic = false, chatTopic = topic) {
            if (state.value.page?.clip?.clipKey != topic.clip) {
                flow.open(entry.url, VideoOpenMode.READER, ReadingVisitRequest(topic.track))?.join()
            }
        }
    }

    // 系统分享入口：严格校验链接与分 P，按打开方式进入应用内阅读、复制或分享；无聊天模型也能运行。
    fun openShared(rawText: String): Boolean {
        val parsed = extractSharedBiliLink(rawText) ?: return false
        load(allowAutomatic = false) {
            flow.open(parsed.url, defaultOpenMode())?.join()
        }
        return true
    }

    fun page(target: VideoPageItem): Job = load {
        pendingContinuation = null
        flow.selectPage(target)
    }

    fun openPartHit(page: ReaderPage, target: PartSearchTarget): Job = load(allowAutomatic = false, partHit = true) {
        pendingContinuation = null
        check(state.value.page?.clip === page.clip && flow.openPartHit(target))
    }

    fun track(id: String): Job = load(id) {}

    fun transcribe(): Job = scope.launch {
        val session = flow.state.value.session as? PublicReadingSession ?: return@launch
        if (fixture || !hasRecognitionService() || !canOfferTranscription()) return@launch
        if (flow.state.value.progress != null) return@launch
        launchPendingTranscription(session, continuation = null)
    }

    fun askCurrent(draft: ChatComposerDraft): Job = scope.launch {
        if (!draft.hasPayload) return@launch
        val currentPage = state.value.page
        if (currentPage != null) {
            val activeChat = chat ?: return@launch
            val thread = activeChat.video(currentPage)
            activeChat.submit(thread, currentPage, currentPage.index, draft)
            return@launch
        }
        requestContinuation(HarmonyContinuation.Question(draft), needsModel = true)
    }

    fun summarizeCurrent(): Job = scope.launch {
        val currentPage = state.value.page
        if (currentPage != null) {
            analysis?.summarize(currentPage)
            return@launch
        }
        requestContinuation(HarmonyContinuation.Overview, needsModel = true)
    }

    fun deliverCurrent(mode: VideoOpenMode): Job {
        require(mode == VideoOpenMode.COPY || mode == VideoOpenMode.SHARE)
        return scope.launch {
            val currentPage = state.value.page
            if (currentPage != null) {
                val text = currentPage.clip.summaryForTrack(currentPage.track)
                if (mode == VideoOpenMode.COPY) copySummary(text) else shareSummary(text)
                return@launch
            }
            requestContinuation(HarmonyContinuation.Delivery(mode), needsModel = false)
        }
    }

    private fun canOfferTranscription(): Boolean =
        flow.canTranscribe && flow.subtitleAvailability()?.loginRequired == false

    private fun requestContinuation(continuation: HarmonyContinuation, needsModel: Boolean) {
        val session = flow.state.value.session as? PublicReadingSession ?: return
        if (fixture || !canOfferTranscription()) {
            state.value = state.value.copy(error = flow.state.value.error ?: "当前视频无法转写。")
            return
        }
        val expectedModel = if (needsModel) {
            activeModelAuthority() ?: run {
                state.value = state.value.copy(error = "请先在设置中添加并启用 AI 平台。")
                return
            }
        } else null
        if (!hasRecognitionService()) {
            val snapshot = asrStore.readSnapshot()
            state.value = state.value.copy(
                error = if (snapshot.requiresBillingConfirm) "请先在字幕识别设置中确认按量计费。"
                else "请先在设置中配置语音识别服务。"
            )
            return
        }
        val existing = pendingContinuation
        if (flow.state.value.progress != null) {
            // 同一分 P 已在转写中时不重复启动，也不覆盖已登记的原操作，保证完成后只续接一次。
            if (existing == null) {
                pendingContinuation = PendingHarmonyContinuation(session, session.clipKey, continuation, expectedModel)
            }
            return
        }
        launchPendingTranscription(
            session = session,
            continuation = PendingHarmonyContinuation(session, session.clipKey, continuation, expectedModel)
        )
    }

    private fun launchPendingTranscription(
        session: PublicReadingSession,
        continuation: PendingHarmonyContinuation?
    ) {
        if (activeTranscription != null || flow.state.value.progress != null) return
        val title = state.value.transcription?.title ?: session.transcriptionTitle
        pendingContinuation = continuation
        state.value = state.value.copy(
            loading = true,
            error = null,
            notice = null,
            transcription = HarmonyTranscriptionState(running = true, title = title)
        )
        val job = flow.startHarmonyTranscription(
            asr = asrStore,
            models = settingsStore,
            onCompleted = { finishedSession, destination, outcome ->
                lateinit var done: Job
                done = scope.launch {
                    try {
                        completeTranscription(finishedSession as PublicReadingSession, destination, outcome)
                    } finally {
                        if (completionJob === done) completionJob = null
                    }
                }
                completionJob = done
            }
        ) { progress ->
            if (flow.state.value.session === session) {
                state.value = state.value.copy(transcription = progress.copy(title = title))
            }
        }
        if (job == null) {
            pendingContinuation = null
            state.value = state.value.copy(loading = false)
            return
        }
        activeTranscription = job
        scope.launch {
            try {
                job.join()
            } finally {
                if (activeTranscription === job) activeTranscription = null
            }
        }
    }

    private suspend fun completeTranscription(
        session: PublicReadingSession,
        destination: VideoOpenMode,
        outcome: ReadingFlow.TranscriptionOutcome
    ) {
        val continuation = pendingContinuation?.takeIf { it.session === session && it.clipKey == session.clipKey }
        pendingContinuation = null
        val current = flow.state.value
        if (current.session !== session || outcome != ReadingFlow.TranscriptionOutcome.DONE) {
            archive.refresh()
            val offer = canOfferTranscription()
            state.value = state.value.copy(
                items = items(),
                loading = false,
                error = current.error ?: archive.error,
                transcription = if (offer) {
                    (state.value.transcription ?: HarmonyTranscriptionState(title = session.transcriptionTitle))
                        .copy(running = false)
                } else null
            )
            return
        }
        // 核对 B 站登录态在转写期间未被撤销；失效则中止续接。
        val accessValid = runCatching { session.checkActiveAccess() }.isSuccess
        if (!accessValid) {
            archive.refresh()
            state.value = state.value.copy(
                items = items(),
                loading = false,
                error = "B 站登录状态已变化，请重新操作。",
                transcription = null
            )
            return
        }
        if (destination != VideoOpenMode.READER) {
            // COPY / SHARE 已由 ReadingFlow.startTranscription -> present 执行原操作一次。
            archive.refresh()
            state.value = state.value.copy(
                items = items(),
                loading = false,
                transcription = null,
                error = archive.error ?: state.value.error
            )
            return
        }
        if (continuation?.action is HarmonyContinuation.Delivery) {
            val clip = session.video
            archive.refresh()
            state.value = state.value.copy(
                items = items(),
                loading = false,
                transcription = null,
                error = archive.error
            )
            if (clip != null) {
                val text = clip.summaryText()
                if (continuation.action.mode == VideoOpenMode.COPY) copySummary(text) else shareSummary(text)
            }
            return
        }
        val openOverview = continuation?.action is HarmonyContinuation.Overview
        val page = enterReaderPage(
            session = session,
            requested = null,
            allowAutomatic = continuation == null,
            partHit = false,
            openChat = continuation?.action is HarmonyContinuation.Question,
            openOverview = openOverview
        )
        state.value = state.value.copy(loading = false, error = archive.error ?: state.value.error)
        if (page == null || continuation == null) return
        if (!matchesExpectedModel(continuation.expectedModel)) {
            state.value = state.value.copy(error = "模型配置或凭据已变化，请重新操作。")
            return
        }
        when (val next = continuation.action) {
            is HarmonyContinuation.Overview -> analysis?.summarize(page)
            is HarmonyContinuation.Question -> {
                val activeChat = chat ?: return
                val thread = activeChat.video(page)
                activeChat.submit(thread, page, page.index, next.draft)
            }
            is HarmonyContinuation.Delivery -> Unit
        }
    }

    fun stopTranscription(): Job = scope.launch {
        pendingContinuation = null
        if (flow.state.value.progress != null) flow.cancel()
    }

    suspend fun chatTranscript(request: HarmonyChatVideoRequest): String? = withContext(scope.coroutineContext.minusKey(Job)) {
        if (!request.transcribe) return@withContext flow.readCachedTranscript(request.clipKey)
        if (request.stop.isCompleted) return@withContext null
        archive.readTranscription(request.clipKey)?.let { return@withContext it }
        val worker = workerSource() ?: throw ReadingSubtitleUnavailable("转写核心尚未加载，请稍后重试。")
        flow.runLinkedTranscription(
            key = request.clipKey,
            stop = request.stop,
            prepare = {
                val permit = currentPermit(request.clip.optRawString("url"))
                try {
                    permit?.checkActive()
                } catch (error: IllegalStateException) {
                    throw ReadingSubtitleUnavailable(error.message ?: "B 站登录状态已变化，请重新操作。")
                }
                val snapshot = asrStore.readSnapshot()
                if (!snapshot.canAutoTranscribe) {
                    throw ReadingSubtitleUnavailable(
                        if (snapshot.requiresBillingConfirm) "请先在字幕识别设置中确认按量计费。"
                        else "请先在字幕识别设置中启用服务并核对计费。"
                    )
                }
                val clip = request.clip
                val url = clip.getValue("url").jsonPrimitive.content
                val title = clip.optRawString("title").orEmpty()
                val reserved = archive.prepareChatTranscription(
                    request.clipKey,
                    title,
                    clip.optRawString("author").orEmpty(),
                    url,
                    clip.optRawString("coverUrl").orEmpty().substringBefore('?')
                )
                if (!reserved) throw ReadingSubtitleUnavailable("无法保存转写，请检查本机书架后重试。")
                val metadata = buildJsonObject {
                    put("clipKey", request.clipKey)
                    clip["aid"]?.let { put("aid", it) }
                    put("url", url)
                    put("title", title)
                    put("description", clip.optRawString("description").orEmpty())
                    put("duration", clip.optFiniteDouble("videoDuration") ?: clip.optFiniteDouble("duration") ?: 0.0)
                }
                HarmonyLinkedTranscriptionHandle(request.clipKey, metadata) to permit
            },
            onCancel = { (handle, _) -> handle.stop() },
            onRefresh = { (handle, _) -> handle.stopIfChanged() },
            onCleanup = { (handle, _) -> handle.stop() }
        ) { (handle, permit) ->
            val data = transcribeHarmonyClip(
                workerSource = worker,
                handle = handle,
                archive = archive,
                asr = asrStore,
                models = settingsStore,
                account = permit,
                loopbackRoutes = loopbackRoutes,
                stop = request.stop
            )
            if (data != null && !request.stop.isCompleted) {
                permit?.checkActive()
                archive.cacheTranscription(request.clipKey, data)
                data
            } else null
        }
    }

    private suspend fun enterReaderPage(
        session: PublicReadingSession,
        requested: String?,
        allowAutomatic: Boolean,
        partHit: Boolean,
        openChat: Boolean = false,
        openOverview: Boolean = false
    ): ReaderPage? {
        val current = flow.state.value
        val video = checkNotNull(session.video)
        val id = requested ?: checkNotNull(current.activeTrack)
        val track = try {
            session.loadTrack(id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            state.value = state.value.copy(error = "字幕轨读取失败，请稍后重新选择。")
            if (requested != null) return null
            video.choices.first()
        }
        flow.selectTrack(track.id)
        val index = flow.state.value.selectedCueIndex
        val marks = readMarks(video.clipKey, track)
        val page = ReaderPage(
            video, track, index, marks,
            loadOfficialSummary = {
                scope.async {
                    if (flow.state.value.session !== session) return@async null
                    try {
                        session.loadOfficialSummary()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                }.await()
            },
            sourceChapters = video.chapters,
            searchParts = if (!video.offline && video.bvid.startsWith("BV")) session::searchParts else null,
            partJump = if (partHit) ReaderJump(index) else null,
            tabRequest = if (openChat) ReaderTabRequest(READER_TAB_CHAT) else null,
            openOverview = openOverview
        )
        analysis?.open(page, allowAutomatic)
        state.value = state.value.copy(
            items = items(),
            page = page,
            transcription = null,
            error = state.value.error ?: session.cacheError,
            notice = if (video.offline) "网络不可用，正在阅读已保存的字幕" else null
        )
        return page
    }

    private fun load(
        requested: String? = null,
        transcribing: Boolean = false,
        allowAutomatic: Boolean = true,
        partHit: Boolean = false,
        chatTopic: VideoTopic? = null,
        begin: suspend () -> Unit
    ): Job = scope.launch {
            if (action != null) return@launch
            action = coroutineContext.job
            state.value = state.value.copy(
                loading = true, error = null, notice = null,
                transcription = if (transcribing) state.value.transcription else null
            )
            try {
                begin()
                val current = flow.state.value
                if (activeTranscription != null || current.progress != null) {
                    // 复制/分享入口触发了自动按需转写，保持转写面板状态等待其自然结束。
                    return@launch
                }
                if (!current.reading) {
                    analysis?.clear()
                    archive.refresh()
                    val offer = canOfferTranscription()
                    state.value = state.value.copy(
                        items = items(),
                        page = null,
                        error = current.error,
                        transcription = if (offer) state.value.transcription ?: HarmonyTranscriptionState(
                            title = (current.session as PublicReadingSession).transcriptionTitle
                        ) else null
                    )
                    return@launch
                }
                if (chatTopic != null && current.activeClip?.clipKey != chatTopic.clip) {
                    state.value = state.value.copy(error = current.error ?: "原视频已变更，请从伴读记录重新打开。")
                    return@launch
                }
                val opened = enterReaderPage(
                    session = current.session as PublicReadingSession,
                    requested = requested,
                    allowAutomatic = allowAutomatic,
                    partHit = partHit,
                    openChat = chatTopic != null
                )
                if (chatTopic != null && opened != null) chat?.selectVideo(chatTopic)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ReadingSubtitleUnavailable) {
                state.value = state.value.copy(error = e.message)
            } catch (_: Exception) {
                state.value = state.value.copy(error = "无法读取 B 站内容，请检查链接、网络和设备存储后重试。")
            } finally {
                action = null
                val stillTranscribing = activeTranscription != null || flow.state.value.progress != null
                state.value = state.value.copy(
                    loading = stillTranscribing,
                    error = archive.error ?: state.value.error
                )
            }
        }

    fun back(): Job = scope.launch {
            pendingContinuation = null
            action?.cancelAndJoin()
            activeTranscription?.cancelAndJoin()
            analysis?.clear()
            flow.close()
            try {
                archive.refresh()
                state.value = LibraryState(items = items(), error = archive.error)
            } catch (_: Exception) {
                state.value = LibraryState(error = "书架读取失败，请检查设备存储后重试。")
            }
        }

    fun select(page: ReaderPage, index: Int) {
        edit {
            if (page == state.value.page) flow.selectCue(index)
        }
    }

    private fun record(clip: String, id: String) = archive.read(clip, id)?.let {
        Json.parseToJsonElement(it).jsonObject
    } ?: buildJsonObject { putJsonArray("turns") {} }

    private fun readMarks(clip: String, track: VideoTrack): Set<Int> {
        val times = record(clip, track.id)["marks"]?.jsonArray?.map { it.jsonPrimitive.double }?.toSet().orEmpty()
        return track.cues.indices.filterTo(mutableSetOf()) { track.cues[it].from in times }
    }

    fun highlight(page: ReaderPage, selected: Set<Int>) {
        edit {
            if (page != state.value.page) return@edit
            val clip = page.clip.clipKey
            val track = page.track
            val previous = record(clip, track.id)
            val times = previous["marks"]?.jsonArray?.map { it.jsonPrimitive.double }?.toSet().orEmpty()
            val picked = selected.map { track.cues[it].from }.toSet()
            val next = if (times.containsAll(picked)) times - picked else times + picked
            val data = JsonObject(previous + ("marks" to JsonArray(next.map(::JsonPrimitive))))
            check(save(clip, track.id, data.toString(), "", false))
            state.value = state.value.copy(page = page.copy(marks = readMarks(clip, track)))
        }
    }

    override fun close() {
        pendingContinuation = null
        analysis?.clear()
        chat?.close()
        flow.close()
        if (vm.isInitialized()) vm.value.close()
    }
}
