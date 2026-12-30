package com.biliscript.harmony

import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.*
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

private const val AUTO_OVERVIEW = "autoGenerateOverview"
private const val TARGET_LANGUAGE = "readerBilingualTargetLang"

internal enum class AnalysisTask { PREPARE, TRANSLATE, OVERVIEW }

internal class AnalysisCost(val message: String) {
    val decision = CompletableDeferred<Boolean>()
}

internal data class AnalysisState(
    val page: ReaderPage? = null,
    val provider: HarmonyAiProvider? = null,
    val costGuard: Boolean = false,
    val automatic: Boolean = false,
    val languages: AnalysisLanguages? = null,
    val translation: List<ReaderCue>? = null,
    val translated: Boolean = false,
    val overview: HarmonyOverview? = null,
    val overviewError: String? = null,
    val translationError: String? = null,
    val running: AnalysisTask? = null,
    val completed: Int = 0,
    val cost: AnalysisCost? = null
)

internal class HarmonyAnalysis(
    private val scope: CoroutineScope,
    private val archive: ArkVideoArchive,
    private val store: HarmonyModelStore,
    private val workerSource: () -> String?,
    private val loopbackRoutes: Map<String, String> = emptyMap()
) {
    val state = MutableStateFlow(AnalysisState())
    private var current by state::value
    val stream = GenerationStream(scope)
    private var active: Job? = null
    private var stopRequest: CompletableDeferred<Boolean>? = null

    fun clear() {
        stopRequest?.complete(true)
        stopRequest = null
        current.cost?.decision?.complete(false)
        active?.cancel()
        active = null
        stream.replace(null)
        current = AnalysisState()
    }

    fun forget(clip: String) {
        if (current.page?.clip?.clipKey == clip) clear()
    }

    fun open(page: ReaderPage, allowAutomatic: Boolean) {
        clear()
        if (page.track.cues.isEmpty()) return
        val snapshot = store.readSnapshot()
        val automatic = store.readRawSetting(AUTO_OVERVIEW) == "1"
        val saved = runCatching {
            archive.readOverview(page.clip.clipKey, page.track.id, page.revision())
                ?.let { HarmonyOverview(Json.parseToJsonElement(it).jsonObject) }
        }.getOrNull()
        current = AnalysisState(page, snapshot.selected, snapshot.enableCostGuard, automatic, overview = saved)
        if (snapshot.selected == null) return
        prepare(page, auto = allowAutomatic && automatic && !page.clip.offline && saved == null)
    }

    fun updateModel(page: ReaderPage) = scope.launch {
        if (page !== current.page) return@launch
        val snapshot = store.readSnapshot()
        if (snapshot.selected == current.provider && snapshot.enableCostGuard == current.costGuard) return@launch
        val old = current
        clear()
        current = AnalysisState(
            page, snapshot.selected, snapshot.enableCostGuard, old.automatic, overview = old.overview
        )
        if (snapshot.selected != null) prepare(page, auto = false)
    }

    fun setAutomatic(page: ReaderPage, enabled: Boolean) = scope.launch {
        if (page !== current.page) return@launch
        try {
            store.writeRawSetting(AUTO_OVERVIEW, if (enabled) "1" else "0")
            current = current.copy(automatic = enabled)
        } catch (_: Exception) {
            current = current.copy(overviewError = "无法保存自动概览设置，请检查设备存储。")
        }
    }

    fun stop(page: ReaderPage) = scope.launch {
        if (page !== current.page) return@launch
        stopRequest?.complete(true)
        current.cost?.decision?.complete(false)
    }

    private fun ReaderPage.revision() = buildJsonArray {
        add(track.language)
        add(toAiContext().getValue("subtitleBody"))
    }.toString().encodeToByteArray().sha256Hex()

    private fun isCurrent(source: AnalysisState): Boolean {
        if (source.page !== current.page) return false
        val snapshot = store.readSnapshot()
        return snapshot.selected == source.provider && snapshot.enableCostGuard == source.costGuard
    }

    private suspend fun confirm(source: AnalysisState, message: String): Boolean {
        val cost = AnalysisCost(message)
        current = current.copy(cost = cost)
        val accepted = cost.decision.await()
        if (current.cost === cost) current = current.copy(cost = null)
        return accepted && isCurrent(source)
    }

    private fun launchTask(
        page: ReaderPage,
        task: AnalysisTask,
        run: suspend (AnalysisState, CompletableDeferred<Boolean>) -> Unit
    ): Job = scope.launch {
        if (page !== current.page || active != null || current.provider == null) return@launch
        val owner = coroutineContext.job
        val stop = CompletableDeferred<Boolean>()
        active = owner
        stopRequest = stop
        val source = current
        val overview = task == AnalysisTask.OVERVIEW
        current = current.copy(
            running = task, completed = 0,
            overviewError = if (overview) null else current.overviewError,
            translationError = if (overview) current.translationError else null
        )
        try {
            if (isCurrent(source)) run(source, stop)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            if (active !== owner || stop.isCompleted && stop.await()) return@launch
            current = when (task) {
                AnalysisTask.OVERVIEW -> current.copy(overviewError = "生成概览失败，请检查网络和模型设置后重试。")
                AnalysisTask.TRANSLATE -> current.copy(translationError = "翻译失败，请检查网络和模型设置后重试。")
                AnalysisTask.PREPARE -> current.copy(translationError = "无法加载翻译语言，请重试。")
            }
        } finally {
            if (active === owner) {
                active = null
                stopRequest = null
                stream.replace(null)
                current = current.copy(running = null, cost = null)
            }
        }
    }

    private suspend fun languages(page: ReaderPage) = analysisLanguages(
        checkNotNull(workerSource()), page.track.language, store.readRawSetting(TARGET_LANGUAGE)
    )

    private fun prepare(page: ReaderPage, auto: Boolean) = launchTask(page, AnalysisTask.PREPARE) { source, _ ->
        val languages = languages(page)
        if (isCurrent(source)) {
            current = current.copy(languages = languages)
            translateOrRestore(current, null)
            if (auto) summarize(page)
        }
    }

    fun selectTarget(page: ReaderPage, target: String) = launchTask(page, AnalysisTask.PREPARE) { source, _ ->
        val languages = checkNotNull(source.languages)
        if (languages.target == target || languages.options.none { it.value == target }) return@launchTask
        store.writeRawSetting(TARGET_LANGUAGE, target)
        current = current.copy(languages = languages.copy(target = target), translated = false, translation = null)
        translateOrRestore(current, null)
    }

    fun translate(page: ReaderPage) = launchTask(page, AnalysisTask.TRANSLATE) { source, stop ->
        when {
            source.translation != null -> current = current.copy(translated = !source.translated)
            source.languages == null -> {
                current = current.copy(languages = languages(page))
                translateOrRestore(current, stop)
            }
            else -> translateOrRestore(source, stop)
        }
    }

    private suspend fun translateOrRestore(source: AnalysisState, stop: CompletableDeferred<Boolean>?) {
        val page = checkNotNull(source.page)
        val clip = page.clip.clipKey
        val track = page.track
        val target = checkNotNull(source.languages).target
        val model = checkNotNull(source.provider)
        val profile = TranslationProfile(model.currentModel, model.id, model.presetId, model.protocol, model.baseUrl)
        val cues = track.cues.mapIndexed { index, cue ->
            TranslationCue(cue.from, cue.endTime(track.cues.getOrNull(index + 1)), cue.content)
        }
        val buffer = TranslationBuffer(archive.readTranslation(clip, track.id, target))
        val cache = TranslationCacheStore(buffer, clip)
        val cached = cache.readLines(track.id, cues, target, profile)
        val lines = cached ?: run {
            if (stop == null || stop.isCompleted || !isCurrent(source)) return
            if (source.costGuard) {
                val prompt = "使用 ${model.currentModel} 翻译整轨 ${cues.size} 段字幕，可能产生多次调用费用。"
                if (!confirm(source, prompt)) return
            }
            val authority = checkNotNull(store.authorityForSaved(model.id))
            val translated = translateHarmonyTrack(
                checkNotNull(workerSource()), authority, loopbackRoutes, track, cues, target, stop
            ) { count ->
                scope.launch {
                    if (stopRequest === stop) current = current.copy(completed = count.coerceAtMost(cues.size))
                }
            } ?: return
            cache.saveLines(track.id, cues, target, translated, profile)
            translated
        }
        if (!isCurrent(source) || stop != null && stop.isCompleted && stop.await()) return
        val saved = cached != null || archive.saveTranslation(clip, track.id, target, checkNotNull(buffer.data))
        current = current.copy(
            translation = cues.mapIndexed { index, cue -> object : TimedReaderCue {
                override val from = cue.from
                override val to = cue.end
                override val content = lines[index]
            } },
            translated = stop != null,
            translationError = if (saved) null else "译文已完成，但未保存到书架。请检查设备存储。"
        )
    }

    fun summarize(page: ReaderPage): Job = scope.launch {
        if (page !== current.page || current.provider == null) return@launch
        if (active != null && current.running == AnalysisTask.PREPARE) {
            active?.join()
        }
        if (page !== current.page || active != null || current.provider == null) return@launch
        launchOverview(page).join()
    }

    private fun launchOverview(page: ReaderPage) = launchTask(page, AnalysisTask.OVERVIEW) { source, stop ->
        val model = checkNotNull(source.provider)
        val requestId = Uuid.random().toString()
        stream.replace(ActiveTaskItem(requestId, "overview"))
        var result: HarmonyOverview? = null
        val finished = runHarmonyGeneration(
            worker = checkNotNull(workerSource()),
            authority = checkNotNull(store.authorityForSaved(model.id)),
            loopbackRoutes = loopbackRoutes,
            task = buildJsonObject {
                put("kind", "overview")
                put("clipKey", page.clip.clipKey)
                put("requestId", requestId)
                put("forceRefresh", source.overview != null)
                putJsonObject("sections") { put("summary", true); put("chapters", true) }
            },
            context = page.toAiContext(),
            settings = buildJsonObject {
                put("enableCostGuard", source.costGuard)
                put("autoGenerateQuestions", true)
                put("summaryIncludeDanmaku", false)
                put("summaryIncludeComments", store.readIncludeComments())
            },
            stop = stop,
            confirmCost = { confirm(source, it) }
        ) { event ->
            if (stopRequest !== stop) return@runHarmonyGeneration
            when (event.optRawString("type")) {
                "overview-delta" -> stream.appendOverview(decodeOverviewFrame(event))
                "overview-ready" -> result = HarmonyOverview(event.getValue("analysis").jsonObject)
            }
        }
        if (!finished || !isCurrent(source)) return@launchTask
        val value = checkNotNull(result)
        if (value.incomplete) {
            current = current.copy(overview = source.overview ?: value, overviewError = "概览未生成完整，请重试。")
            return@launchTask
        }
        val saved = archive.cacheOverview(page.clip.clipKey, page.track.id, page.revision(), value.data.toString())
        current = current.copy(overview = value, overviewError = if (saved) null else "概览未保存，请检查设备存储。")
    }
}
