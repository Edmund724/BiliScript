package com.biliscript.harmony

import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.reader.ReadingSubtitleUnavailable
import com.biliscript.mobile.reader.SubtitleIndexCache
import com.biliscript.mobile.reader.matchPartSubtitles
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.*

internal class HarmonyGenerationNotice(override val message: String) : Exception(message)

private const val GENERATE = """
    let stopped = false;
    __aiWaitStop().then(cancel => {
        if (cancel) {
            stopped = true;
            biliscriptCore.abortGeneration();
        }
    });
    try {
        const {task, context, provider, settings} = input;
        const config = {provider, settings, searchProviders: []};
        $STAGE_GENERAL_HISTORY
        if (task.activeSegmentId && input.anchor) {
            if (!await stage(task.messages.slice(0, -1))) __aiSummary(null);
        }
        const generate = request => biliscriptCore.generate(request, context, config,
            undefined, undefined, task.activeSegmentId ? async raw => __aiSummary(raw) : undefined);
        try {
            await generate(task);
        } catch (error) {
            const prefix = "费用确认：";
            if (!settings.enableCostGuard || !error?.message?.startsWith(prefix)) throw error;
            if (stopped || !await __aiConfirmCost(error.message.slice(prefix.length)) || stopped) return "stopped";
            await generate({...task, costConfirmed: true});
        }
        return stopped ? "stopped" : "done";
    } catch (error) {
        if (stopped) return "stopped";
        throw error;
    } finally {
        __aiComplete();
    }
"""

internal suspend fun runHarmonyGeneration(
    worker: String,
    authority: HarmonyModelAuthority,
    loopbackRoutes: Map<String, String>,
    task: JsonObject,
    context: JsonObject,
    settings: JsonObject,
    stop: CompletableDeferred<Boolean>,
    confirmCost: suspend (String) -> Boolean,
    onVideoTranscript: (suspend (HarmonyChatVideoRequest) -> String?)? = null,
    subtitleIndex: SubtitleIndexCache? = null,
    storage: MemoryStorage = MemoryStorage(),
    anchor: JsonObject? = null,
    onAnchor: (JsonObject?) -> Unit = {},
    takeSteers: () -> JsonArray = { JsonArray(emptyList()) },
    onEvent: (JsonObject) -> Unit
): Boolean = coroutineScope {
    val reader = coroutineContext.minusKey(Job)
    val events = Channel<JsonObject>(Channel.UNLIMITED)
    val receiver = launch {
        for (event in events) {
            if (stop.isCompleted && stop.await()) continue
            onEvent(event)
        }
    }
    val payload = buildJsonObject {
        put("task", task)
        put("context", context)
        put("provider", authority.toWorkerProviderJson())
        put("settings", settings)
        anchor?.let { put("anchor", it) }
    }
    var summary = anchor
    try {
        val status = withIsolatedJsvm(worker, "BiliScript-Generation", storage = storage, installExtra = { scope, js ->
            val reads = when {
                task.optRawString("kind") == "chat" -> if (context.optRawString("bvid")?.startsWith("BV") == true) {
                    if (subtitleIndex != null) {
                        js.function("__readSubtitleIndex") { subtitleIndex.read(it.single() as String) }
                        js.function("__writeSubtitleIndex") { subtitleIndex.write(it[0] as String, it[1] as String) }
                    }
                    js.asyncFunction("__matchPartSubtitles") { matchPartSubtitles(it.single() as String) }
                    GenerationReads.VIDEO_CHAT
                } else GenerationReads.CHAT_LINKS
                settings["summaryIncludeComments"]?.jsonPrimitive?.boolean == true -> GenerationReads.COMMENTS
                else -> GenerationReads.NONE
            }
            if (task.optRawString("kind") == "chat" && onVideoTranscript != null) {
                js.asyncFunction("__aiVideoTranscript") { args ->
                    val request = Json.parseToJsonElement(args.single() as String).jsonObject
                    val mode = request.optRawString("mode")
                    val transcribe = when (mode) {
                        "cached" -> false
                        "transcribe" -> true
                        else -> error("未知的字幕读取方式。")
                    }
                    val clipKey = request.getValue("clipKey").jsonPrimitive.content
                    val clip = request.getValue("clip").jsonObject
                    try {
                        if (stop.isCompleted) {
                            return@asyncFunction buildJsonObject { put("error", "已停止回答。") }.toString()
                        }
                        val data = withContext(reader) {
                            onVideoTranscript(HarmonyChatVideoRequest(clipKey, clip, transcribe, stop))
                        }
                        if (stop.isCompleted) {
                            return@asyncFunction buildJsonObject { put("error", "已停止回答。") }.toString()
                        }
                        if (data == null) "null" else {
                            val fields = Json.parseToJsonElement(data).jsonObject
                            check(fields.optRawString("subtitleSource") == "offscreen_asr" &&
                                fields.optRawString("selectedSubtitleId") == "asr")
                            buildJsonObject {
                                put("body", fields.getValue("subtitleBody"))
                                fields["selectedSubtitleLang"]?.let { put("language", it) }
                            }.toString()
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (unavailable: ReadingSubtitleUnavailable) {
                        buildJsonObject { put("error", unavailable.message) }.toString()
                    } catch (_: Exception) {
                        if (!transcribe) "null" else buildJsonObject {
                            put("error", "转写失败，请检查网络和语音模型后重试。")
                        }.toString()
                    }
                }
            }
            HarmonyModelHttp(scope, authority, loopbackRoutes, reads = reads).also { it.install(js) }
        }) { js ->
            js.asyncFunction("__aiTakeSteers") { withContext(reader) { takeSteers().toString() } }
            js.function("__aiSummary") { args ->
                summary = (args.single() as? String)?.let { Json.parseToJsonElement(it).jsonObject }
            }
            js.asyncFunction("__aiWaitStop") { stop.await() }
            js.asyncFunction("__aiConfirmCost") { args ->
                coroutineScope {
                    val decision = async(reader) { confirmCost(args.single() as String) }
                    try {
                        select {
                            stop.onAwait { false }
                            decision.onAwait { it }
                        }
                    } finally {
                        decision.cancel()
                    }
                }
            }
            js.function("__aiComplete") { stop.complete(false) }
            js.function("__aiEvent") { args ->
                if (stop.isCompleted) return@function Unit
                val event = Json.parseToJsonElement(args.single() as String).jsonObject
                check(event["requestId"] == task.getValue("requestId") && event["clipKey"] == task.getValue("clipKey"))
                if (event.optRawString("type") == "chat") {
                    check(event["conversationId"] == task.getValue("conversationId"))
                }
                events.trySend(event).getOrThrow()
            }
            js.evaluateWorkerJson(payload, GENERATE)
        }
        onAnchor(summary)
        status == "done" && !stop.await()
    } finally {
        stop.complete(false)
        events.close()
        receiver.join()
    }
}
