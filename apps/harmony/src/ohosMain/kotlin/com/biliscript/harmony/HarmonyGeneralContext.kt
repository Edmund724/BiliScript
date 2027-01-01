package com.biliscript.harmony

import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.core.encodeChatQuote
import com.biliscript.mobile.reader.GeneralRecallIndex
import com.biliscript.mobile.reader.MemoryStorage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*

internal suspend fun nextGeneralSegment(worker: String, previous: MobileChatTurn, draft: ChatComposerDraft): String {
    val input = buildJsonObject {
        putJsonArray("messages") {
            addJsonObject {
                put("role", "user")
                put("segmentId", previous.segmentId)
                put("createdAt", previous.createdAtMs)
            }
            addJsonObject {
                put("role", "user")
                put("content", draft.text)
                draft.quote?.let { put("quote", encodeChatQuote(it)) }
            }
        }
    }
    return withIsolatedJsvm(worker, "BiliScript-ChatSegment") {
        it.evaluateWorkerJson(input, "return biliscriptCore.reader.history.prepareGeneralMessages(input.messages, Date.now()).segmentId;")
    }
}

// 每轮 JSVM 独立。把本段原文交给共享历史模块校验摘要的覆盖边界和消息指纹。
internal const val STAGE_GENERAL_HISTORY = """
    const history = biliscriptCore.reader.history;
    async function stage(messages) {
        const {clipKey, conversationId, activeSegmentId} = task;
        await history.saveConversation(clipKey, {
            id: conversationId, kind: "chat", contextKey: clipKey, messages,
            updatedAt: Date.now(), isVideoContext: false
        });
        return input.anchor && await history.patchSummaryAnchor(clipKey, conversationId, input.anchor, activeSegmentId);
    }
"""

internal suspend fun compactGeneral(
    worker: String, thread: HarmonyChatThread, anchor: JsonObject?,
    authority: HarmonyModelAuthority?, loopbackRoutes: Map<String, String>, manual: Boolean
): JsonObject? {
    val input = buildJsonObject {
        putJsonObject("task") {
            put("clipKey", "general")
            put("conversationId", thread.id.conversationId)
            put("activeSegmentId", thread.id.entryId)
        }
        put("messages", thread.state.value.turns.questions())
        anchor?.let { put("anchor", it) }
        authority?.let { put("provider", it.toWorkerProviderJson()) }
        put("mode", if (manual) "manual" else "background")
    }
    return withIsolatedJsvm(worker, "BiliScript-ChatSummary", installExtra = { scope, js ->
        authority?.let { HarmonyModelHttp(scope, it, loopbackRoutes).also { http -> http.install(js) } }
    }) { js ->
        val result = js.evaluateWorkerJson(input, """
            const {task, provider} = input;
            $STAGE_GENERAL_HISTORY
            await stage(input.messages);
            const {clipKey, conversationId, activeSegmentId} = task;
            if (!await history.canCompactConversation(clipKey, conversationId, activeSegmentId)) return null;
            if (!provider) return {};
            return await biliscriptCore.compactConversation(task, {provider}, input.mode);
        """)
        Json.parseToJsonElement(result) as? JsonObject
    }
}

internal suspend fun backfillGeneralIndex(worker: String, recall: GeneralRecallIndex) {
    try {
        withIsolatedJsvm(worker, "BiliScript-ChatIndex", storage = MemoryStorage(recall = recall)) { js ->
            val input = buildJsonObject {}
            while (js.evaluateWorkerJson(input, "return await biliscriptCore.reader.history.backfillGeneralIndex();") == "false") {
                yield()
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        // 未提交的批次仍在共享索引队列中，下次发送前会重试。
    }
}
