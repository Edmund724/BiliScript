package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatModelSelector
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.chat.isGeneralNewChatCommand
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.chat.OverviewFrame
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.reader.ContactSheetAttachmentMeta
import com.biliscript.mobile.reader.OverviewChapter
import com.biliscript.mobile.reader.rememberOfficialSummary
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.theme.BiliEmptyStateText
import kotlin.time.Clock
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

internal fun Reader.modelAction(onModels: (() -> Unit)?, busy: Boolean): (@Composable () -> Unit)? {
    if (sample || onModels == null) return null
    val model = activeChatModel
    if (this is CoreReader && model != null) return { AppleChatModelMenu(this, model, busy, onModels) }
    val label = modelName ?: return null
    return { ChatModelSelector(label = label, busy = busy, onClick = onModels) }
}

internal class TrackChatState(
    reader: Reader, scope: CoroutineScope, track: Transcript, notes: TrackNotes?
) {
    val translation = TranslationState(reader, scope, track)
    val stream = GenerationStream(scope)
    var overview by mutableStateOf(notes?.overview)
    var summarizing by mutableStateOf(false)
    var summaryJob: Job? = null
    var summaryError by mutableStateOf<String?>(null)
}

internal class ChatState(
    reader: Reader,
    scope: CoroutineScope,
    val track: Transcript,
    private val notes: TrackNotes?,
    val topic: VideoTopic,
    private val shared: TrackChatState,
    elapsed: () -> Long
) : ConversationState(reader, scope, notes?.history ?: TurnHistory(), elapsed, ordinaryId = null) {
    constructor(reader: Reader, scope: CoroutineScope, track: Transcript, notes: TrackNotes?, elapsed: () -> Long) :
        this(reader, scope, track, notes, notes?.topic ?: VideoTopic(reader.clipKey, track.code),
            TrackChatState(reader, scope, track, notes), elapsed)

    override val topicId get() = topic.id
    val overview get() = shared.overview
    val overviewFrames get() = shared.stream.state
    val summarizing get() = shared.summarizing
    val summaryJob get() = shared.summaryJob
    val summaryError get() = shared.summaryError
    val translation get() = shared.translation
    private val contactSheetMetaByImageId = mutableStateMapOf<String, ContactSheetAttachmentMeta>()
    val lastContactSheetMeta: ContactSheetAttachmentMeta?
        get() = input.images.asReversed().firstNotNullOfOrNull { contactSheetMetaByImageId[it.id] }

    internal fun recordContactSheetMeta(imageId: String, meta: ContactSheetAttachmentMeta) {
        contactSheetMetaByImageId[imageId] = meta
    }

    internal fun contactSheetMetaFor(imageId: String): ContactSheetAttachmentMeta? =
        contactSheetMetaByImageId[imageId]

    internal fun launchAttachmentTask(block: suspend CoroutineScope.() -> Unit) {
        scope.launch(block = block)
    }

    override val generating get() = super.generating || summarizing || translation.running

    override val replyTarget get() = notes?.let { TaskTarget(TaskKind.VIDEO_CHAT, reader.clipKey, topic.storageTrack) }

    fun summarize(forceRefresh: Boolean = true, deep: Boolean = false) {
        if (generating || !reader.configured) return
        val lease = reader.taskHost?.beginTask(reader::stop)
        if (lease?.expired == true) {
            shared.summaryError = "请回到应用后再生成总结。"
            return
        }
        shared.summarizing = true
        shared.summaryError = null
        shared.summaryJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var outcome = TaskOutcome.CANCELLED
            val updates = Channel<OverviewFrame>(Channel.UNLIMITED)
            val receiver = launch { for (event in updates) shared.stream.appendOverview(event) }
            try {
                val result = reader.summarize(track, forceRefresh, deep) { updates.trySend(it) }
                if (result == null) {
                    shared.summaryError = "已停止生成。"
                } else {
                    updateOverview(result)
                    outcome = if (result.incomplete || notes?.failed == true) TaskOutcome.FAILED else TaskOutcome.DONE
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                outcome = TaskOutcome.FAILED
                shared.summaryError = "总结失败，请检查网络和模型设置后重试。"
            } finally {
                updates.close()
                withContext(NonCancellable) {
                    receiver.join()
                    shared.stream.flush()
                    shared.stream.replace(null)
                    shared.summarizing = false
                    lease?.finish(outcome, notes?.let { TaskTarget(TaskKind.OVERVIEW, reader.clipKey, track.code) })
                }
            }
        }
    }

    fun updateOverview(result: Overview) {
        if (result.incomplete && overview?.incomplete == false) {
            shared.summaryError = "本次生成的内容不完整，已保留原总结。"
            return
        }
        shared.overview = result
        notes?.saveOverview(result)
    }

    fun submit(raw: String, at: Int, onNew: () -> Unit) {
        if (input.copy(text = raw).isGeneralNewChatCommand()) {
            draft = ""
            onNew()
        } else ask(raw, at, fromComposer = true)
    }

    fun ask(raw: String, at: Int, fromComposer: Boolean = false) {
        val time = track.cues[at].from
        val turn = if (fromComposer) submittedTurn(raw, time) ?: return
        else Turn(raw.trim().takeIf { it.isNotEmpty() } ?: return, time)
        send(turn, at, turns.size, clearDraft = fromComposer)
    }

    override fun retry(turn: Turn, row: Int) = send(turn, track.indexAt(turn.seconds), row, clearDraft = false)

    private fun send(turn: Turn, at: Int, row: Int, clearDraft: Boolean) {
        submit(turn.copy(createdAtMs = Clock.System.now().toEpochMilliseconds()), row, clearDraft) { previous, tools, steers, emit ->
            reader.ask(turn, track, at, previous, overview, tools, steers, topic.id, emit)
        }
    }

    override suspend fun save(history: TurnHistory) {
        notes?.save(history)
        check(notes?.failed != true)
    }
}

@Composable
internal fun ChatState.Chat(
    selected: Int, title: String, duration: Double, onModels: (() -> Unit)?,
    openVideo: ((Double) -> Unit)?, initialQuestions: List<String> = emptyList(),
    sourceChapters: List<OverviewChapter> = emptyList(), overviewRequest: Long = 0L,
    canCaptureFrames: Boolean = false, onNew: () -> Unit = {}, jump: (Int) -> Unit
) {
    val jumpToTime: (Double) -> Unit = openVideo ?: { jump(track.indexAt(it)) }
    val speech = LocalSpeech.current
    val voice = dictation(speech)
    AutoReadReplies(speech, completedReplies, voice)
    DisposableEffect(speech, track) {
        onDispose {
            if (speech?.active != "quote") speech?.stop()
        }
    }
    val display = translation.display
    val currentCue = if (reader.sample) null else remember(reader.clipKey, display, selected) {
        buildSubtitleQuoteDraft(reader.clipKey, listOf(selected), display.cues) { it.end }
    }
    val officialSummary = rememberOfficialSummary(reader.clipKey.takeIf {
        !reader.sample && overview == null && !busy
    }, reader::loadOfficialSummary)
    val showOverview = reader.configured || overview != null || sourceChapters.isNotEmpty() || officialSummary != null
    val setup: (@Composable () -> Unit)? = if (reader.configured) null else {
        {
            if (onModels == null) BiliEmptyStateText("可在字幕页将原文发给 AI。")
            else if (!showOverview) AiSetupPrompt(onOpenSettings = onModels, actionModifier = Modifier.testTag("setup-chat"))
        }
    }
    MobileChat(
        turns = turns,
        busy = busy,
        draft = input,
        error = attachmentError ?: error,
        conversationKey = topic.id,
        onDraft = { input = it },
        onSubmit = { submit(it, selected, onNew) },
        onEdit = { index, text -> resend(index, text) },
        onStop = ::stop,
        onRetry = { index ->
            speech?.stop()
            resend(index)
        },
        video = VideoChatContext(
            selectedSeconds = track.cues[selected].from,
            trackLabel = track.label,
            title = title,
            onAsk = { ask(it, selected) },
            onJump = jumpToTime,
            diagramSeekLimit = duration.takeIf { track.timestampsReliable && it > 0 },
            sampleLanguage = track.code.takeIf { reader.sample },
            onQuoteContext = currentCue?.let { cue -> { quote = ChatQuoteAttachment.fromSubtitleQuote(cue) } },
            autoQuestions = reader.chatSettings.autoGenerateQuestions,
            overviewQuestions = overview?.questions.orEmpty(),
            overviewRequest = overviewRequest,
            initialQuestions = if (reader.sample) emptyList() else initialQuestions,
            overview = if (showOverview) {
                {
                    ChatOverview(
                        duration, sourceChapters, officialSummary, onModels, jumpToTime, overviewRequest,
                        jumpToChapter = if (reader.sample || openVideo == null) {
                            { chapter -> jump(track.chapterIndex(chapter)) }
                        } else null
                    )
                }
            } else null,
            headerAction = { ReadingScaleMenu() }
        ),
        composerAction = reader.modelAction(onModels, generating || voice?.active == true),
        sendOnEnter = reader.chatSettings.chatSendOnEnter,
        followUps = followUps(track.cues[selected].from),
        onEditFollowUp = ::editFollowUp,
        blocked = summarizing || translation.running || selectingAttachments || compacting,
        compaction = compaction(LocalReaderNotice.current),
        attachmentActions = attachmentActions(),
        imageDecoder = LocalAttachmentPicker.current?.decode,
        listState = scroll,
        unconfigured = setup,
        voice = voice,
        autoReadMenu = videoFrameSheetMenu(duration, canCaptureFrames, speech?.autoReadMenu()),
        activeSpeechId = speech?.active,
        onRead = speech?.let { it::toggle }
    )
}
