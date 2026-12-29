package com.biliscript.harmony

import com.biliscript.mobile.reader.ReaderCue
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withTimeout

private const val ANALYSIS_PROVIDER = "https://analysis.replay.test/v1"
private const val ANALYSIS_ENDPOINT = "http://127.0.0.1:19281"

// 等待受控端点确认第一块已写出，再通过正式任务入口停止。
private suspend fun awaitAnalysisChunk(stage: String) = coroutineScope {
    val request = RcpCall()
    try {
        request.start(this, "$ANALYSIS_ENDPOINT/$stage", "GET", emptyMap(), null, 15000u)
        check(request.head.await().status == 200) { "analysis pause $stage" }
        check(request.read()?.decodeToString() == "ok")
    } finally {
        request.cancel()
    }
}

private suspend fun HarmonyAnalysis.ready(page: ReaderPage, allowAutomatic: Boolean = true) {
    open(page, allowAutomatic)
    val prepared = state.first {
        it.page === page && it.running == null && (it.languages != null || it.translationError != null)
    }
    check(prepared.translationError == null) { "analysis languages" }
}

private suspend fun HarmonyAnalysis.waitForCost() = checkNotNull(state.first {
    it.cost != null || it.translationError != null
}.cost) { "analysis cost" }

private fun pageForAnalysis(id: String, cues: List<ReaderCue>, offline: Boolean = false): ReaderPage {
    val track = VideoTrack(id, id, cues)
    val clip = PublicVideo(
        clipKey = sampleClip, title = "核实信息", author = "BiliScript",
        url = "https://www.bilibili.com/video/" + sampleClip.split('|')[1], coverUrl = "",
        pageIndex = 1, pages = emptyList(), choices = listOf(track), duration = 80.0, offline = offline, aid = "42"
    )
    return ReaderPage(clip, track, 0, emptySet())
}

private suspend fun HarmonyAnalysis.verifyTranslation(page: ReaderPage) {
    val declined = translate(page)
    waitForCost().decision.complete(false)
    declined.join()
    check(state.value.translation == null && state.value.translationError == null) { "analysis declined" }

    val cancelled = translate(page)
    waitForCost().decision.complete(true)
    awaitAnalysisChunk("translation")
    stop(page).join()
    cancelled.join()
    check(state.value.translation == null && state.value.translationError == null) { "analysis stop translation" }

    val retry = translate(page)
    waitForCost().decision.complete(true)
    retry.join()
    val lines = checkNotNull(state.value.translation) { "analysis retry translation" }
    check(lines.size == page.track.cues.size && lines.map { it.from } == page.track.cues.map { it.from })
    check(lines.all { it.content.startsWith("Translated cue ") } && state.value.translated)
    ready(page)
    check(state.value.translation?.map { it.content } == lines.map { it.content }) { "analysis translation cache" }
    translate(page).join()
    check(state.value.translated && state.value.cost == null)
    selectTarget(page, "ja").join()
    check(state.value.translation == null && !state.value.translated) { "analysis target isolation" }
    selectTarget(page, "en").join()
    check(state.value.translation != null) { "analysis target restore" }
}

private suspend fun HarmonyAnalysis.verifyOverview(page: ReaderPage) {
    summarize(page).join()
    val first = checkNotNull(state.value.overview) { "analysis generate" }
    check(first.questions.isNotEmpty()) { "analysis questions" }
    val chapter = first.chapters.single { it.timeSec == 9.0 }
    check(page.track.analysisJump(chapter).index == 1) { "analysis chapter jump" }

    val refresh = summarize(page)
    awaitAnalysisChunk("refresh")
    stop(page).join()
    refresh.join()
    check(state.value.overview === first && state.value.overviewError == null) { "analysis stop refresh" }
    ready(page)
    check(state.value.overview?.data == first.data) { "analysis persisted refresh" }
    summarize(page).join()
    val next = checkNotNull(state.value.overview)
    check(next.summary != first.summary) { "analysis retry overview" }

    val revised = pageForAnalysis("zh", page.track.cues.dropLast(1))
    ready(revised)
    check(state.value.overview == null && state.value.translation == null) { "analysis subtitle revision" }
    ready(page)
    check(state.value.overview?.data == next.data) { "analysis restore revision" }
}

internal suspend fun replayAnalysis(worker: String, directory: String, bundle: String): String = withTimeout(90_000) {
    ArkDatabase(directory, bundle, "analysis-replay.db").use { db ->
        val archive = ArkVideoArchive(db)
        val store = HarmonyModelStore(db, "replay.analysis")
        val analysis = HarmonyAnalysis(
            this, archive, store, { worker }, mapOf(
                ANALYSIS_PROVIDER to "$ANALYSIS_ENDPOINT/v1", "https://api.bilibili.com/" to "$ANALYSIS_ENDPOINT/"
            )
        )
        try {
            archive.deleteVideo(sampleClip)
            store.clearAllProviders()
            store.setCostGuard(true)
            store.writeRawSetting("autoGenerateOverview", "0")
            store.writeRawSetting("readerBilingualTargetLang", "en")
            check(store.saveProvider(HarmonyProviderInput(
                id = "analysis", name = "离线概览", presetId = "custom", baseUrl = ANALYSIS_PROVIDER,
                protocol = "openai", models = listOf("analysis-model"), activeModel = "analysis-model",
                enabled = true, requiresKey = false
            )))
            val page = pageForAnalysis("zh", chinese.take(10))
            checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
            analysis.ready(page)
            analysis.verifyTranslation(page)
            store.setIncludeComments(true)
            analysis.verifyOverview(page)
            store.setIncludeComments(false)
            analysis.setAutomatic(page, true).join()
            check(analysis.state.value.automatic)
            val other = pageForAnalysis("en", english.take(10))
            val requests = MutableStateFlow(0)
            check(replayRequestGuard.compareAndSet(null) {
                requests.update { it + 1 }
                error("analysis unexpected upload")
            })
            try {
                analysis.open(pageForAnalysis("zh", emptyList()), allowAutomatic = true)
                check(analysis.state.value.page == null) { "analysis empty subtitles" }
                analysis.ready(pageForAnalysis("en", other.track.cues, offline = true))
                check(analysis.state.value.overview == null) { "analysis offline" }
                analysis.ready(other, allowAutomatic = false)
                check(analysis.state.value.overview == null) { "analysis shared link" }
            } finally {
                replayRequestGuard.value = null
            }
            check(requests.value == 0) { "analysis automatic requests" }
            analysis.ready(other)
            val done = analysis.state.first { it.running == null && (it.overview != null || it.overviewError != null) }
            check(done.overview != null && done.translation == null) { "analysis automatic track" }
            analysis.forget(sampleClip)
            check(analysis.state.value.page == null)
            "ok translation=10 cached=10 cost_declined=1 cancelled=2 chapter_index=1 revision=1 tracks=2 " +
                "guarded_requests=${requests.value}"
        } finally {
            analysis.clear()
            archive.deleteVideo(sampleClip)
            store.clearAllProviders()
        }
    }
}
