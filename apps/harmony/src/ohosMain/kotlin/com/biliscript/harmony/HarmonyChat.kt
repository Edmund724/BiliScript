package com.biliscript.harmony

import com.biliscript.mobile.chat.*
import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.core.decodeChatFrame
import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.reader.ActiveTaskItem
import com.biliscript.mobile.reader.ContactSheetMode
import com.biliscript.mobile.reader.ConversationSession
import com.biliscript.mobile.reader.SubtitleIndexCache
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.*

internal class HarmonyCostDecision(val message: String) {
    val answer = CompletableDeferred<Boolean>()
}

internal data class HarmonyChatState(
    val turns: List<MobileChatTurn>,
    val requestId: String? = null,
    val cost: HarmonyCostDecision? = null,
    val error: String? = null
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
    val session = ConversationSession(scope, { signal?.complete(true) }, {})

    suspend fun confirm(message: String): Boolean {
        val decision = HarmonyCostDecision(message)
        state.value = state.value.copy(cost = decision)
        return try {
            decision.answer.await()
        } finally {
            state.value = state.value.copy(cost = null)
        }
    }

    fun release() {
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
    private val segments by lazy {
        archive.generalSegments().toMutableMap().also { entries.value = it.segmentEntries() }
    }
    private val subtitleIndex = SubtitleIndexCache()
    val general = MutableStateFlow<HarmonyChatThread?>(null)
    val entries = MutableStateFlow<List<ConversationEntry>>(emptyList())
    val historyError = MutableStateFlow<String?>(null)

    private fun thread(id: HarmonyThreadId) = sessions.getOrPut(id) {
        HarmonyChatThread(id, scope, if (id.clip == null) segments[id].orEmpty() else archive.chatTurns(id))
    }

    suspend fun video(page: ReaderPage) = withContext(reader) {
        thread(HarmonyThreadId(page.clip.clipKey, page.track.id))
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

    private fun select(id: HarmonyThreadId) {
        val previous = general.value
        general.value = thread(id)
        if (previous != null && previous.id != id && previous.id !in segments) {
            sessions.remove(previous.id)?.release()
        }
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
                segments.keys.firstOrNull { it.entryId == id }?.let(::select)
            }
        }
    }

    fun newGeneral() = scope.launch {
        updateHistory { select(newSegment()) }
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
            updateSegment(key, emptyList())
            if (general.value?.id == key) selectRecent()
            historyError.value = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            historyError.value = "删除对话失败，请检查设备存储后重试。"
        }
    }

    fun forgetVideo(clip: String) {
        sessions.keys.filter { it.clip == clip }.forEach { sessions.remove(it)?.release() }
    }

    fun quote(page: ReaderPage, draft: SubtitleQuoteDraft) = scope.launch {
        if (draft.clipKey != page.clip.clipKey) return@launch
        withVideo(page) { it.draft.update { value -> value.copy(quote = ChatQuoteAttachment.fromSubtitleQuote(draft)) } }
    }

    fun draftQuestion(page: ReaderPage, text: String) = scope.launch {
        withVideo(page) { it.draft.update { value -> value.copy(text = text) } }
    }

    private fun withVideo(page: ReaderPage, block: (HarmonyChatThread) -> Unit) {
        updateHistory { block(thread(HarmonyThreadId(page.clip.clipKey, page.track.id))) }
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

    fun stop(thread: HarmonyChatThread) = scope.launch { thread.session.stop() }

    fun submit(thread: HarmonyChatThread, page: ReaderPage?, selected: Int, draft: ChatComposerDraft) =
        scope.launch { start(thread, page, selected, draft, true, null) }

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
            start(thread, page, 0, draft, false, index)
        }

    private fun start(
        thread: HarmonyChatThread, page: ReaderPage?, selected: Int, draft: ChatComposerDraft,
        fromComposer: Boolean, retry: Int?
    ) {
        val state = thread.state.value
        if (!thread.session.available || !draft.hasPayload || state.requestId != null) return
        if (thread.id.clip != page?.clip?.clipKey || page != null && thread.id.thread != page.track.id) return
        val index = retry ?: state.turns.size
        val nowMs = kotlin.time.Clock.System.now().toEpochMilliseconds()
        val turn = MobileChatTurn(
            question = chatQuestion(draft.text, draft.quote, page != null),
            quote = draft.quote,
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
        val requestId = Uuid.random().toString()
        val prior = state.turns.take(index)
        val later = state.turns.drop(index + 1)
        val stop = CompletableDeferred<Boolean>()
        thread.signal = stop
        thread.pendingSegmentLabel = null
        thread.state.value = HarmonyChatState(prior + turn, requestId)
        if (page == null) updateSegment(thread.id, prior + turn + later)
        val cleared = fromComposer && thread.draft.compareAndSet(draft, draft.cleared())
        thread.session.launchReply {
            val task = buildJsonObject {
                put("kind", "chat")
                put("requestId", requestId)
                put("conversationId", thread.id.conversationId)
                put("clipKey", thread.id.clip ?: "general")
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
                    task, context, settings, stop, thread::confirm, onVideoTranscript, subtitleIndex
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
            val updated = prior + result + later
            if (thread.session.available) {
                if (!runCatching { archive.saveChat(thread.id, updated) }.getOrDefault(false)) {
                    error = "对话保存失败，请检查设备存储后重试。"
                }
                if (page == null) updateSegment(thread.id, updated)
            }
            thread.state.value = HarmonyChatState(updated, error = error)
            thread.stream.replace(null)
        }
    }

    override fun close() {
        subtitleIndex.close()
        sessions.values.forEach { it.release() }
        sessions.clear()
    }
}
