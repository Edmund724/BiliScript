package com.biliscript.harmony

import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.reader.matchPartSubtitles
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select
import kotlinx.serialization.json.*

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
        const generate = request => biliscriptCore.generate(request, context, config);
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
    }
    try {
        val status = withIsolatedJsvm(worker, "BiliScript-Generation", installExtra = { scope, js ->
            val reads = when {
                task.optRawString("kind") == "chat" -> if (context.optRawString("bvid")?.startsWith("BV") == true) {
                    js.asyncFunction("__matchPartSubtitles") { matchPartSubtitles(it.single() as String) }
                    GenerationReads.VIDEO_CHAT
                } else GenerationReads.CHAT_LINKS
                settings["summaryIncludeComments"]?.jsonPrimitive?.boolean == true -> GenerationReads.COMMENTS
                else -> GenerationReads.NONE
            }
            HarmonyModelHttp(scope, authority, loopbackRoutes, reads = reads).also { it.install(js) }
        }) { js ->
            js.asyncFunction("__aiTakeSteers") { "[]" }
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
        status == "done" && !stop.await()
    } finally {
        stop.complete(false)
        events.close()
        receiver.join()
    }
}
