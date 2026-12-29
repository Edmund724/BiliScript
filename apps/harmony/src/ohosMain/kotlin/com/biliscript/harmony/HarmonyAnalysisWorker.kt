package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.*
import com.biliscript.mobile.settings.SettingsOption
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.*

internal class HarmonyOverview(val data: JsonObject) : OverviewContent {
    private val entries = data.getValue("chapters").jsonArray
    override val summary = data.getValue("summary").jsonPrimitive.content
    override val chapters = entries.map { decodeOverviewChapter(it.jsonObject) }
    override val hasConclusion = data.optBooleanOrFalse("hasConclusion")
    override val questions = decodeSuggestedQuestions(data, distinct = true)
    override val communitySupplement = data["communitySupplement"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
    val incomplete = data.optBooleanOrFalse("summaryFailed") ||
        !data["failedRanges"]?.jsonArray.isNullOrEmpty() || entries.any { it.jsonObject.optBooleanOrFalse("missingSummary") }
}

internal fun VideoTrack.analysisJump(chapter: OverviewChapter) = ReaderJump(
    findChapterCueIndex(
        cues, { cues[it].endTime(cues.getOrNull(it + 1)) },
        chapter.timeSec, chapter.toSec ?: Double.POSITIVE_INFINITY
    )
)

internal data class AnalysisLanguages(val target: String, val options: List<SettingsOption<String>>)

internal suspend fun analysisLanguages(worker: String, source: String, preferred: String?) =
    withIsolatedJsvm(worker, "BiliScript-Languages") { js ->
        val result = js.evaluateWorkerJson(buildJsonObject {
            put("source", source)
            put("preferred", preferred)
        }, "return await biliscriptCore.settings.getTranslationLanguageView(input.source, input.preferred);")
        val view = Json.parseToJsonElement(result).jsonObject
        AnalysisLanguages(checkNotNull(view.optNonBlankString("effectiveTarget")), view.getValue("options").jsonArray.map {
            val option = it.jsonObject
            SettingsOption(checkNotNull(option.optNonBlankString("value")), checkNotNull(option.optNonBlankString("label")))
        })
    }

// 共享缓存编解码在 Dispatchers.Default 执行，ArkData 读写须回到持有归档的阅读线程。
internal class TranslationBuffer(var data: String?) : TranslationArchive {
    override fun readTranslation(clip: String, track: String, target: String) = data
    override fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean {
        this.data = data
        return true
    }
}

internal suspend fun translateHarmonyTrack(
    worker: String,
    authority: HarmonyModelAuthority,
    loopbackRoutes: Map<String, String>,
    track: VideoTrack,
    cues: List<TranslationCue>,
    target: String,
    stop: CompletableDeferred<Boolean>,
    progress: (Int) -> Unit
): List<String>? = withIsolatedJsvm(
    worker, "BiliScript-Translate",
    installExtra = { scope, js ->
        HarmonyModelHttp(scope, authority, loopbackRoutes).also { it.install(js) }
    }
) { js ->
    if (stop.isCompleted) return@withIsolatedJsvm null
    var count = 0
    js.function("__translationCue") { if (!stop.isCompleted) progress(++count) }
    js.asyncFunction("__aiWaitStop") { stop.await() }
    js.function("__aiComplete") { stop.complete(false) }
    val input = buildJsonObject {
        put("provider", authority.toWorkerProviderJson())
        put("track", track.id)
        put("source", track.language)
        put("target", target)
        putJsonArray("items") {
            cues.forEach { cue ->
                addJsonObject {
                    put("from", cue.from)
                    put("to", cue.end)
                    put("content", cue.content)
                }
            }
        }
    }
    val raw = js.evaluateWorkerJson(input, """
        const controller = new AbortController();
        const {signal} = controller;
        __aiWaitStop().then(cancel => { if (cancel) controller.abort(); });
        const http = {
            supportsStreaming: true,
            request: options => biliscriptCore.http.request({...options, signal})
        };
        try {
            const provider = {...input.provider, provider:{id:input.provider.id}, isFallback:false};
            const result = await biliscriptCore.translate(http, {
                ...input, provider, glossary:"", segmentationStrategy:"off"
            });
            return result.body;
        } finally {
            __aiComplete();
        }
    """.trimIndent())
    if (stop.await()) return@withIsolatedJsvm null
    val lines = Json.parseToJsonElement(raw).jsonArray
    check(lines.size == cues.size)
    lines.mapIndexed { index, line ->
        val item = line.jsonObject
        check(item.optFiniteDouble("from") == cues[index].from && item.optFiniteDouble("to") == cues[index].end)
        checkNotNull(item.optNonBlankString("content"))
    }
}
