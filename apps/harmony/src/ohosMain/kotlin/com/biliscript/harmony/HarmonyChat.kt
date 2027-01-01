package com.biliscript.harmony

import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.core.decodeChatFrame
import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.ConversationSession
import com.biliscript.mobile.reader.GeneralRecallIndex
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.reader.SubtitleIndexCache
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.reader.videoRecallMessages
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.*

internal fun Map<VideoTopic, VideoTopic>.topicFor(page: ReaderPage): VideoTopic {
    val base = VideoTopic(page.clip.clipKey, page.track.id)
    return this[base] ?: base
}

internal class HarmonyCostDecision(val message: String) {
    val answer = CompletableDeferred<Boolean>()
}

internal data class HarmonyChatState(
    val turns: List<MobileChatTurn>,
    val requestId: String? = null,
    val cost: HarmonyCostDecision? = null,
    val error: String? = null,
    val compacting: Boolean = false
) {
    fun displaying(frame: ActiveTaskItem?): List<MobileChatTurn> {
        if (requestId == null || frame == null || frame.requestId != requestId) return turns
        return turns.dropLast(1) + turns.last().copy(
            answer = frame.partialText,
            thinking = frame.partialThinking.takeIf(String::isNotEmpty),
            toolSteps = frame.partialToolSteps,
            notice = frame.chatNotice,
            processStartedAtMs = frame.processStartedAtMs,
            processElapsedMs = frame.processElapsedMs
        )
    }
}

internal class HarmonyChatThread(
    val id: HarmonyThreadId,
    scope: CoroutineScope,
    previous: List<MobileChatTurn>
) {
    val draft = MutableStateFlow(ChatComposerDraft())
    val state = MutableStateFlow(HarmonyChatState(previous))
    val stream = GenerationStream(scope)
    var signal: CompletableDeferred<Boolean>? = null
    var pendingSegmentLabel: String? = null
    val queue = ChatFollowUpQueue<Unit> { _, _ -> true }
    val session = ConversationSession(scope, { signal?.complete(true) }, queue::pause)
    var compactJob: Job? = null

    fun takeSteers(): JsonArray {
        if (!session.available || session.stopping) return JsonArray(emptyList())
        val items = queue.takeSteers(Unit)
        if (items.isEmpty()) return JsonArray(emptyList())
        val current = state.value.turns
        val last = current.last()
        state.value = state.value.copy(turns = current.dropLast(1) + last.copy(
            followUpQuestions = last.followUpQuestions + items.map { it.draft.text.trim() }
        ))
        return buildJsonArray {
            for (item in items) addJsonObject {
                put("role", "user")
                put("id", item.id)
                put("content", item.draft.text.trim())
            }
        }
    }

    suspend fun confirm(message: String): Boolean {
        val decision = HarmonyCostDecision(message)
        state.value = state.value.copy(cost = decision)
        return try {
            decision.answer.await()
        } finally {
            state.update { if (it.cost === decision) it.copy(cost = null) else it }
        }
    }

    fun release() {
        compactJob?.cancel()
        session.detach()
        session.stop()
        stream.replace(null)
    }
}

internal class HarmonyChat(
    private val scope: CoroutineScope,
    private val archive: ArkVideoArchive,
    private val store: HarmonyModelStore,
    private val workerSource: () -> String?,
    private val replay: Boolean = false,
    private val loopbackRoutes: Map<String, String> = if (replay) chatReplayRoutes else emptyMap(),
    private val onVideoTranscript: (suspend (HarmonyChatVideoRequest) -> String?)? = null
) : AutoCloseable {
    private val reader = scope.coroutineContext.minusKey(Job)
    private val sessions = mutableMapOf<HarmonyThreadId, HarmonyChatThread>()
    private val recall = GeneralRecallIndex()
    private var indexing: Job? = null
    private val anchors = mutableMapOf<HarmonyThreadId, JsonObject>()
    private val segments by lazy {
        archive.generalSegments(recall::replaceStream) { id, anchor -> anchors[id] = anchor }.toMutableMap().also { loaded ->
            entries.value = loaded.segmentEntries()
            val videos = archive.videoChatRows()
            for (row in videos) {
                val topic = checkNotNull(row.id.topic)
                val raw = archive.read(topic.clip, topic.storageTrack) ?: continue
                recall.replaceVideo(topic, videoRecallMessages(raw))
            }
            if (loaded.isNotEmpty() || videos.isNotEmpty()) workerSource()?.let { worker ->
                indexing = scope.launch { backfillGeneralIndex(worker, recall) }
            }
        }
    }
    private var selectedSegment = false
    private var pendingDraft: HarmonyThreadId? = null

    private fun indexSegment(id: HarmonyThreadId, turns: List<MobileChatTurn>) {
        val messages = turns.questions(textOnly = true)
        id.topic?.let { recall.replaceVideo(it, messages) }
            ?: id.segmentId?.let { recall.replaceSegment(it, messages) }
    }

    private val subtitleIndex = SubtitleIndexCache()
    private val pendingVideos = mutableMapOf<HarmonyThreadId, HarmonyVideoChatRow>()
    val selectedTopics = MutableStateFlow<Map<VideoTopic, VideoTopic>>(emptyMap())
    val videoRevision = MutableStateFlow(0)
    val general = MutableStateFlow<HarmonyChatThread?>(null)
    val entries = MutableStateFlow<List<ConversationEntry>>(emptyList())
    val historyError = MutableStateFlow<String?>(null)

    init {
        scope.launch { updateHistory { segments } }
    }

    private fun thread(id: HarmonyThreadId) = sessions.getOrPut(id) {
        val turns = if (id.clip == null) segments[id].orEmpty() else archive.chatTurns(id) { anchors[id] = it }
        HarmonyChatThread(id, scope, turns)
    }

    private fun videoTopic(page: ReaderPage) = selectedTopics.value.topicFor(page)

    suspend fun video(page: ReaderPage) = withContext(reader) {
        thread(HarmonyThreadId(videoTopic(page)))
    }

    fun selectVideo(topic: VideoTopic) {
        val base = VideoTopic(topic.clip, topic.track)
        val previous = selectedTopics.value[base] ?: base
        if (previous == topic) return
        val old = HarmonyThreadId(previous)
        sessions[old]?.let { active ->
            active.queue.pause()
            if (active.state.value.turns.isEmpty() && !active.draft.value.hasPayload) sessions.remove(old)?.release()
        }
        selectedTopics.update { it + (base to topic) }
    }

    fun newVideo(page: ReaderPage) = scope.launch {
        updateHistory {
            val current = videoTopic(page)
            if (thread(HarmonyThreadId(current)).state.value.turns.isEmpty()) return@updateHistory
            val draft = sessions.values.firstOrNull {
                val topic = it.id.topic
                topic != null && topic.clip == current.clip && topic.track == current.track &&
                    it.state.value.turns.isEmpty() && it.draft.value.hasPayload
            }
            selectVideo(draft?.id?.topic ?: VideoTopic.create(current.clip, current.track))
        }
    }

    fun videoRows() = (pendingVideos.values + archive.videoChatRows()).distinctBy { it.id }

    fun videoNotes(topic: VideoTopic): String? {
        val id = HarmonyThreadId(topic)
        val active = sessions[id]?.takeIf { id in pendingVideos } ?: return archive.read(topic.clip, topic.storageTrack)
        return buildJsonObject {
            putJsonArray("turns") {
                active.state.value.displaying(active.stream.state.value).forEach { turn ->
                    addJsonObject {
                        put("question", turn.question)
                        put("answer", turn.answer)
                        put("followUps", Json.encodeToJsonElement(turn.followUpQuestions))
                    }
                }
            }
        }.toString()
    }

    private fun updateHistory(action: () -> Unit) {
        try {
            historyError.value = null
            action()
        } catch (_: Exception) {
            historyError.value = "无法读写对话历史，请检查设备存储后重试。"
        }
    }

    private fun newSegment() = HarmonyThreadId(null, GENERAL_MAIN_STREAM_ID, "seg_${Uuid.random().toString().take(12)}")

    private fun select(id: HarmonyThreadId, explicit: Boolean = false) {
        val previous = general.value
        if (previous?.id != id) previous?.queue?.pause()
        general.value = thread(id)
        selectedSegment = explicit
        if (previous != null && previous.id != id && previous.id !in segments) {
            if (previous.draft.value.hasPayload) {
                pendingDraft?.takeUnless { it == id }?.let { sessions.remove(it)?.release() }
                pendingDraft = previous.id
            } else sessions.remove(previous.id)?.release()
        }
        if (pendingDraft == id) pendingDraft = null
    }

    private fun selectRecent() {
        val keys = segments.keys
        val recent = entries.value.maxByOrNull { it.updatedAtMs }
        select(keys.firstOrNull { it.entryId == recent?.id } ?: newSegment())
    }

    private fun updateSegment(id: HarmonyThreadId, turns: List<MobileChatTurn>) {
        if (turns.isEmpty()) segments.remove(id) else segments[id] = turns
        entries.value = segments.segmentEntries()
    }

    fun openGeneral(id: String? = null) = scope.launch {
        updateHistory {
            if (id == null) {
                if (general.value == null) selectRecent()
            } else {
                segments.keys.firstOrNull { it.entryId == id }?.let { select(it, explicit = true) }
            }
        }
    }

    fun newGeneral() = scope.launch {
        updateHistory {
            if (general.value?.state?.value?.turns?.isEmpty() != true) select(pendingDraft ?: newSegment())
        }
    }

    fun openArticle(article: MobileArticle, question: String) = scope.launch {
        updateHistory {
            val id = newSegment()
            val session = thread(id)
            session.pendingSegmentLabel = article.title.take(48).ifBlank { "图文伴读" }
            session.draft.value = ChatComposerDraft(question, attachments = listOf(article.attachment))
            select(id)
        }
    }

    fun deleteGeneral(id: String) = scope.launch {
        try {
            val key = segments.keys.firstOrNull { it.entryId == id } ?: return@launch
            val active = sessions[key]
            fun remove() = archive.saveChat(key, emptyList())
            check(active?.session?.delete { remove() } ?: remove())
            sessions.remove(key)?.release()
            anchors.remove(key)
            indexSegment(key, emptyList())
            updateSegment(key, emptyList())
            if (general.value?.id == key) selectRecent()
            historyError.value = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            historyError.value = "删除对话失败，请检查设备存储后重试。"
        }
    }

    suspend fun deleteVideoConversation(id: HarmonyThreadId): Boolean = withContext(reader) {
        val active = sessions[id]
        suspend fun remove() = archive.removeVideoChat(id)
        if (!(active?.session?.delete(::remove) ?: remove())) return@withContext false
        sessions.remove(id)?.release()
        anchors.remove(id)
        val topic = checkNotNull(id.topic)
        recall.removeVideo(topic)
        pendingVideos.remove(id)
        val base = VideoTopic(topic.clip, topic.track)
        if ((selectedTopics.value[base] ?: base) == topic) {
            selectVideo(if (topic == base) VideoTopic.create(topic.clip, topic.track) else base)
        }
        historyError.value = null
        videoRevision.value++
        true
    }

    fun forgetVideo(clip: String) {
        pendingVideos.keys.removeAll { it.clip == clip }
        selectedTopics.update { selected -> selected.filterKeys { it.clip != clip } }
        anchors.keys.removeAll { it.clip == clip }
        recall.removeClip(clip)
        videoRevision.value++
        sessions.keys.filter { it.clip == clip }.forEach {
            sessions.remove(it)?.release()
        }
    }

    fun quote(page: ReaderPage, draft: SubtitleQuoteDraft) = scope.launch {
        if (draft.clipKey != page.clip.clipKey) return@launch
        withVideo(page) { it.draft.update { value -> value.copy(quote = ChatQuoteAttachment.fromSubtitleQuote(draft)) } }
    }

    fun draftQuestion(page: ReaderPage, text: String) = scope.launch {
        withVideo(page) { it.draft.update { value -> value.copy(text = text) } }
    }

    private fun withVideo(page: ReaderPage, block: (HarmonyChatThread) -> Unit) {
        updateHistory { block(thread(HarmonyThreadId(videoTopic(page)))) }
    }

    fun ask(page: ReaderPage, selected: Int, text: String) = scope.launch {
        withVideo(page) { start(it, page, selected, ChatComposerDraft(text), false, null) }
    }

    suspend fun attachmentLimits() = harmonyAttachmentLimits(checkNotNull(workerSource()))

    suspend fun pick(thread: HarmonyChatThread, photo: Boolean, maxBytes: Int) {
        val draft = thread.draft.value
        val picked = pickHarmonyAttachment(checkNotNull(workerSource()), draft, photo, maxBytes) ?: return
        currentCoroutineContext().ensureActive()
        thread.draft.update {
            if (it.images != draft.images || it.attachments != draft.attachments) it
            else it.copy(images = picked.images, attachments = picked.attachments)
        }
    }

    suspend fun attachContactSheet(
        thread: HarmonyChatThread,
        page: ReaderPage?,
        mode: ContactSheetMode,
        pickLocal: Boolean,
        biliSession: HarmonyBiliRequestSession? = null
    ) {
        val draft = thread.draft.value
        if (draft.images.size >= CHAT_IMAGE_MAX_COUNT) {
            throw AttachmentError("最多添加 $CHAT_IMAGE_MAX_COUNT 张图片，请先移除已有图片。")
        }
        val result = generateVideoContactSheet(page, mode, pickLocal, biliSession) ?: return
        currentCoroutineContext().ensureActive()
        val sheet = result.attachment
        val total = draft.images.sumOf { it.sizeBytes } + sheet.sizeBytes
        if (total > CHAT_IMAGE_MAX_TOTAL_BYTES) {
            throw AttachmentError("图片总大小超出限制，请先移除部分图片后重试。")
        }
        thread.draft.update {
            if (it.images != draft.images || it.images.size >= CHAT_IMAGE_MAX_COUNT) it
            else it.copy(images = it.images + sheet)
        }
    }

    suspend fun selectModel(choice: ChatModelChoice) = withContext(reader) {
        store.selectModel(choice.providerId, choice.model)
    }

    fun stop(thread: HarmonyChatThread) = scope.launch {
        if (thread.state.value.compacting) thread.compactJob?.cancel() else thread.session.stop()
    }

    fun followUps(thread: HarmonyChatThread, page: ReaderPage? = null, selected: Int = 0) = ChatFollowUpActions(
        thread.queue, steerByDefault = false,
        submit = { steer ->
            val draft = thread.draft.value
            if (thread.session.available && thread.state.value.requestId != null && !thread.session.stopping &&
                draft.hasPayload && !draft.isGeneralNewChatCommand() && thread.draft.compareAndSet(draft, draft.cleared())) {
                thread.queue.enqueue(ChatFollowUp(Unit, draft, steer))
            }
        },
        drain = { drain(thread, page, selected) }
    )

    private fun drain(thread: HarmonyChatThread, page: ReaderPage?, selected: Int) {
        if (thread.state.value.requestId != null || thread.state.value.compacting) return
        val next = thread.queue.next() ?: return
        start(thread, page, selected, next.draft, false, null)
        if (thread.state.value.requestId != null) thread.queue.update(next, null)
        else thread.queue.pause()
    }

    fun compaction(thread: HarmonyChatThread, state: HarmonyChatState) = ChatCompactionActions(
        compacting = state.compacting,
        available = {
            val worker = workerSource()
            if (worker == null || state.turns.isEmpty()) false else try {
                compactHarmonyChat(worker, thread, anchors[thread.id], null, loopbackRoutes, manual = true, confirm = false) != null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                false
            }
        },
        onCompact = { compact(thread, manual = true) }
    )

    private fun compact(thread: HarmonyChatThread, manual: Boolean) {
        val state = thread.state.value
        if (!thread.session.available || state.requestId != null || state.compacting) return
        val worker = workerSource() ?: return
        val turns = state.turns
        val previous = thread.compactJob
        if (manual) thread.state.value = state.copy(compacting = true, error = null)
        thread.compactJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val lastAnchor = anchors[thread.id]
                previous?.join()
                if (anchors[thread.id] !== lastAnchor || thread.state.value.turns !== turns) return@launch
                val snapshot = store.readSnapshot()
                val authority = checkNotNull(snapshot.selected?.let { store.authorityForSaved(it.id) })
                val anchor = compactHarmonyChat(
                    worker, thread, anchors[thread.id], authority, loopbackRoutes, manual, snapshot.enableCostGuard
                )
                ensureActive()
                if (!thread.session.available || thread.state.value.turns !== turns) return@launch
                if (anchor != null) {
                    check(archive.saveChat(thread.id, turns, anchor, conversationChanged = false))
                    anchors[thread.id] = anchor
                } else if (manual) thread.state.update { it.copy(error = "本段没有可进一步压缩的消息。") }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (manual) thread.state.update { it.copy(error = "对话压缩失败，请检查模型设置后重试。") }
            } finally {
                if (manual) thread.state.update { it.copy(compacting = false) }
            }
        }
    }

    fun submit(thread: HarmonyChatThread, page: ReaderPage?, selected: Int, draft: ChatComposerDraft) =
        scope.launch {
            if (page == null && thread !== general.value || page != null && thread.id.topic != videoTopic(page)) return@launch
            if (draft.isGeneralNewChatCommand()) {
                thread.draft.compareAndSet(draft, draft.cleared())
                if (page == null) newGeneral().join() else newVideo(page).join()
                return@launch
            }
            if (thread.state.value.requestId != null || thread.state.value.compacting) return@launch
            if (page != null) {
                start(thread, page, selected, draft, true, null)
                return@launch
            }
            val previous = thread.state.value.turns.lastOrNull()
            if (thread.id.segmentId != null && previous != null && !selectedSegment) {
                val worker = workerSource()
                if (worker == null) {
                    thread.state.update { it.copy(error = "对话服务尚未加载，请稍后重试。") }
                    return@launch
                }
                val next = try {
                    nextGeneralSegment(worker, previous, draft)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    thread.state.update { it.copy(error = "读取对话上下文失败，请重试。") }
                    return@launch
                }
                if (thread !== general.value || thread.state.value.turns.lastOrNull() !== previous) return@launch
                if (!selectedSegment && next != thread.id.segmentId) {
                    val id = HarmonyThreadId(null, GENERAL_MAIN_STREAM_ID, next)
                    thread.draft.compareAndSet(draft, draft.cleared())
                    this@HarmonyChat.thread(id).draft.value = draft
                    select(id)
                }
            }
            start(checkNotNull(general.value), null, selected, draft, true, null)
        }

    fun editFollowUp(
        thread: HarmonyChatThread, page: ReaderPage?, row: Int, questionIndex: Int, replacement: String
    ) = scope.launch {
        val original = thread.state.value.turns.getOrNull(row) ?: return@launch
        val draft = ChatComposerDraft(original.question, original.quote, original.images, original.attachments)
        start(thread, page, 0, draft, false, row, original.followUpQuestions.take(questionIndex - 1) + replacement.trim())
    }

    fun retry(thread: HarmonyChatThread, page: ReaderPage?, index: Int, replacement: String? = null) =
        scope.launch {
            val original = thread.state.value.turns.getOrNull(index) ?: return@launch
            val text = replacement?.trim() ?: original.question
            if (text.isEmpty()) return@launch
            val submitted = ChatComposerDraft(text, original.quote, original.images, original.attachments)
            // 附件单独提交时问题由 chatQuestion 补全，重试成功后仍需清掉未编辑的原草稿。
            val draft = thread.draft.value.takeIf {
                replacement == null && it.copy(text = chatQuestion(it.text, it.quote, page != null)) == submitted
            } ?: submitted
            val followUps = if (replacement == null) original.followUpQuestions else emptyList()
            start(thread, page, 0, draft, false, index, followUps)
        }

    private fun start(
        thread: HarmonyChatThread, page: ReaderPage?, selected: Int, draft: ChatComposerDraft,
        fromComposer: Boolean, retry: Int?, followUps: List<String> = emptyList()
    ) {
        val state = thread.state.value
        if (!thread.session.available || !draft.hasPayload || state.requestId != null || state.compacting) return
        if (thread.id.topic != page?.let(::videoTopic)) return
        val index = retry ?: state.turns.size
        val nowMs = kotlin.time.Clock.System.now().toEpochMilliseconds()
        val turn = MobileChatTurn(
            question = chatQuestion(draft.text, draft.quote, page != null),
            quote = draft.quote,
            followUpQuestions = followUps,
            images = draft.images,
            attachments = draft.attachments,
            seconds = state.turns.getOrNull(index)?.seconds ?: page?.track?.cues?.getOrNull(selected)?.from ?: 0.0,
            segmentId = if (page == null) thread.id.entryId else null,
            segmentLabel = if (retry == null) thread.pendingSegmentLabel else state.turns[index].segmentLabel,
            createdAtMs = nowMs
        )
        val worker = workerSource()
        val snapshot = runCatching { store.readSnapshot() }.getOrNull()
        val provider = snapshot?.selected
        val authority = provider?.let { runCatching { store.authorityForSaved(it.id) }.getOrNull() }
        if (worker == null || snapshot == null || authority == null) {
            thread.state.value = state.copy(error = if (worker == null) "对话服务尚未加载，请稍后重试。"
                else "模型不可用，请检查平台和密钥设置。")
            return
        }
        thread.compactJob?.cancel()
        val requestId = Uuid.random().toString()
        val prior = state.turns.take(index)
        val stop = CompletableDeferred<Boolean>()
        thread.signal = stop
        thread.pendingSegmentLabel = null
        thread.state.value = HarmonyChatState(prior + turn, requestId)
        if (page == null) updateSegment(thread.id, prior + turn) else {
            pendingVideos[thread.id] = HarmonyVideoChatRow(
                thread.id, page.clip.title, page.clip.author, page.clip.url, turn.question.take(120), nowMs
            )
            videoRevision.value++
        }
        val cleared = fromComposer && thread.draft.compareAndSet(draft, draft.cleared())
        thread.session.launchReply {
            val task = buildJsonObject {
                put("kind", "chat")
                put("requestId", requestId)
                put("conversationId", thread.id.conversationId)
                put("clipKey", thread.id.clip ?: "general")
                if (page == null) put("activeSegmentId", thread.id.entryId)
                else put("historySegmentId", thread.id.entryId)
                put("messages", prior.questions(turn))
            }
            val context = page?.toAiContext() ?: buildJsonObject { put("isVideoContext", false) }
            val settings = buildJsonObject {
                put("enableCostGuard", snapshot.enableCostGuard)
                put("summaryIncludeDanmaku", false)
                put("summaryIncludeComments", page != null && snapshot.includeComments)
                put("webSearchEnabled", false)
                put("autoGenerateQuestions", page != null && !replay)
                if (page == null && snapshot.personalMemories.isNotEmpty()) {
                    put("personalMemories", Json.encodeToJsonElement(snapshot.personalMemories))
                }
            }
            var done: ChatFrame? = null
            var error: String? = null
            val complete = try {
                val finished = runHarmonyGeneration(
                    worker, authority, loopbackRoutes,
                    task, context, settings, stop, thread::confirm, onVideoTranscript, subtitleIndex,
                    storage = MemoryStorage(recall = recall),
                    anchor = anchors[thread.id],
                    onAnchor = { if (it == null) anchors.remove(thread.id) else anchors[thread.id] = it },
                    takeSteers = thread::takeSteers
                ) { message ->
                    if (message.optRawString("type") != "chat" || !thread.session.available || thread.session.stopping)
                        return@runHarmonyGeneration
                    check(done == null)
                    val frame = decodeChatFrame(message)
                    if (frame.eventType == "done") done = frame
                    else thread.stream.acceptChat(frame) { name, _ -> "正在调用 $name" }
                }
                check(!finished || thread.session.stopping || !thread.session.available || done != null)
                finished && done != null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (!thread.session.stopping) {
                    error = when {
                        failure.message?.contains("字幕识别") == true ||
                            failure.message?.contains("登录") == true ||
                            failure.message?.contains("转写") == true -> failure.message
                        draft.images.isNotEmpty() -> "图片提问失败，请检查模型是否支持图片，或移除图片后重试。"
                        else -> "回答失败，请检查网络和模型设置后重试。"
                    }
                    if (cleared && (draft.images.isNotEmpty() || draft.attachments.isNotEmpty())) {
                        thread.draft.compareAndSet(draft.cleared(), draft)
                    }
                }
                false
            } finally {
                thread.signal = null
            }
            thread.stream.flush()
            val streamed = thread.state.value.displaying(thread.stream.state.value)
            val result = streamed.last().copy(
                stopped = !complete,
                suggestions = done?.questions.orEmpty(),
                processStartedAtMs = null
            )
            if (complete && retry != null && (draft.images.isNotEmpty() || draft.attachments.isNotEmpty())) {
                thread.draft.compareAndSet(draft, draft.cleared())
            }
            val updated = prior + result
            if (thread.session.available) {
                if (!runCatching { archive.saveChat(thread.id, updated, anchors[thread.id]) }.getOrDefault(false)) {
                    error = "对话保存失败，请检查设备存储后重试。"
                } else {
                    indexSegment(thread.id, updated)
                    pendingVideos.remove(thread.id)
                }
                if (page == null) updateSegment(thread.id, updated) else videoRevision.value++
            }
            thread.state.value = HarmonyChatState(updated, error = error)
            thread.stream.replace(null)
            if (thread.session.available) {
                if (complete && error == null) {
                    drain(thread, page, selected)
                    if (updated.size >= 3) compact(thread, manual = false)
                } else thread.queue.pause()
            }
        }
    }

    override fun close() {
        indexing?.cancel()
        subtitleIndex.close()
        sessions.values.forEach { it.release() }
        sessions.clear()
    }
}
