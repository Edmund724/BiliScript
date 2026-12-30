@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.MobileArticle
import com.biliscript.mobile.home.LibraryActions
import com.biliscript.mobile.home.ShelfItem
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.cinterop.COpaquePointer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

internal data class ReaderPage(
    val clip: PublicVideo, val track: VideoTrack, val index: Int, val marks: Set<Int>,
    val loadOfficialSummary: (suspend () -> OfficialSummary?)? = null,
    val sourceChapters: List<OverviewChapter> = emptyList(),
    val searchParts: (suspend (PartSearchRequest) -> List<PartSearchResult>)? = null,
    val partJump: ReaderJump? = null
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

internal class ReadingController(
    override val archive: ArkVideoArchive,
    private val segments: COpaquePointer,
    private val fixture: Boolean,
    private val scope: CoroutineScope,
    private val settingsStore: HarmonyModelStore,
    private val asrStore: HarmonyAsrStore,
    private val biliAccount: HarmonyBiliAccount?,
    private val workerSource: () -> String?,
    chatReplay: Boolean
) : ReadingFlowHost, AutoCloseable {
    private val vm = lazy { ReaderVm() }
    private val flow = ReadingFlow(this, scope)
    val chat = if (!fixture || chatReplay) HarmonyChat(scope, archive, settingsStore, workerSource, chatReplay) else null
    val analysis = if (fixture) null else HarmonyAnalysis(scope, archive, settingsStore, workerSource)
    private var action: Job? = null
    val state = MutableStateFlow(LibraryState(items = items()))
    val actions = LibraryActions(
        onToggleFavorite = { id -> edit { toggleFavorite(id) } },
        onRemoveRecent = { id -> edit { hideRecent(id) } },
        onDelete = { id -> edit {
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
        state.value = state.value.copy(article = null)
    }

    override fun onRedirected(target: Any) {
        state.value = state.value.copy(page = null, article = target as MobileArticle)
    }

    override fun currentPermit(link: String?) = if (fixture) null else biliAccount?.videoSession()
    val videoSession: HarmonyBiliRequestSession? get() = if (fixture) null else biliAccount?.videoSession()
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
            biliSession = permit as? HarmonyBiliRequestSession
        )

    override fun copySummary(text: String) {
        scope.launch {
            val res = HarmonyHostBridge.copyText(text)
            state.value = state.value.copy(
                notice = if (res.ok) "已复制完整字幕和提示词" else null,
                error = if (res.ok) null else (res.error ?: "复制字幕失败")
            )
        }
    }

    override fun shareSummary(text: String) {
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

    // 打开阅读器和自动概览都不授权上传音频。只有用户主动点击转写时才启动任务。
    override fun onAutoTranscribe(session: ReadingSession, destination: VideoOpenMode) = Unit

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

    fun open(input: String) = load {
        flow.open(input, VideoOpenMode.READER)?.join()
    }

    // 系统分享入口：严格校验链接与分 P，按打开方式进入应用内阅读、复制或分享；无聊天模型也能运行。
    fun openShared(rawText: String): Boolean {
        val parsed = extractSharedBiliLink(rawText) ?: return false
        load(allowAutomatic = false) {
            flow.open(parsed.url, defaultOpenMode())?.join()
        }
        return true
    }

    fun page(target: VideoPageItem) = load {
        flow.selectPage(target)
    }

    fun openPartHit(page: ReaderPage, target: PartSearchTarget) = load(allowAutomatic = false, partHit = true) {
        check(state.value.page?.clip === page.clip && flow.openPartHit(target))
    }

    fun track(id: String) = load(id) {}

    fun transcribe() = load(transcribing = true) {
        val pending = state.value.transcription ?: return@load
        if (fixture || !hasRecognitionService()) return@load
        flow.startHarmonyTranscription(asrStore, settingsStore) {
            state.value = state.value.copy(transcription = it.copy(title = pending.title))
        }?.join()
    }

    fun stopTranscription() {
        scope.launch { if (flow.state.value.progress != null) flow.cancel() }
    }

    private fun load(
        requested: String? = null,
        transcribing: Boolean = false,
        allowAutomatic: Boolean = true,
        partHit: Boolean = false,
        begin: suspend () -> Unit
    ) {
        scope.launch {
            if (action != null) return@launch
            action = coroutineContext.job
            state.value = state.value.copy(
                loading = true, error = null, notice = null,
                transcription = if (transcribing) state.value.transcription else null
            )
            try {
                begin()
                val current = flow.state.value
                if (!current.reading) {
                    analysis?.clear()
                    archive.refresh()
                    val offer = flow.canTranscribe && flow.subtitleAvailability()?.loginRequired == false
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
                val session = current.session as PublicReadingSession
                val video = checkNotNull(session.video)
                val id = requested ?: checkNotNull(current.activeTrack)
                val track = try {
                    session.loadTrack(id)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    state.value = state.value.copy(error = "字幕轨读取失败，请稍后重新选择。")
                    if (requested != null) return@launch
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
                    partJump = if (partHit) ReaderJump(index) else null
                )
                analysis?.open(page, allowAutomatic)
                state.value = state.value.copy(
                    page = page,
                    transcription = null,
                    error = state.value.error ?: session.cacheError,
                    notice = if (video.offline) "网络不可用，正在阅读已保存的字幕" else null
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: ReadingSubtitleUnavailable) {
                state.value = state.value.copy(error = e.message)
            } catch (_: Exception) {
                state.value = state.value.copy(error = "无法读取 B 站内容，请检查链接、网络和设备存储后重试。")
            } finally {
                action = null
                state.value = state.value.copy(loading = false, error = archive.error ?: state.value.error)
            }
        }
    }

    fun back() {
        scope.launch {
            action?.cancelAndJoin()
            analysis?.clear()
            flow.close()
            try {
                archive.refresh()
                state.value = LibraryState(items = items(), error = archive.error)
            } catch (_: Exception) {
                state.value = LibraryState(error = "书架读取失败，请检查设备存储后重试。")
            }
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
        analysis?.clear()
        chat?.close()
        flow.close()
        if (vm.isInitialized()) vm.value.close()
    }
}
