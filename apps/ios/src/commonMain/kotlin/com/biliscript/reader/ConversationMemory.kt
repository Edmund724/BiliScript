package com.biliscript.reader

import kotlinx.serialization.json.*

// 视频正文按字幕轨保存在书架，只在压缩或恢复摘要时装入临时会话。
internal const val VIDEO_MEMORY = """
    const history = biliscriptCore.reader.history;
    async function stageVideo(key, id, messages, summaryAnchor) {
        await history.saveConversation(key, {
            kind:"chat", id, contextKey:key, isVideoContext:true,
            messages, summaryAnchor, updatedAt: Date.now()
        });
    }
"""

internal fun TurnHistory.compactionInput(id: String?, model: ChatModel?, background: Boolean) = buildJsonObject {
    if (id != null) {
        put("id", id)
        lastOrNull()?.segmentId?.let { put("activeSegmentId", it) }
    } else {
        put("messages", promptMessages())
        context.summaryAnchor?.let { put("anchor", it) }
    }
    if (model != null) {
        put("provider", model.workerProvider())
        put("confirm", model.enableCostGuard)
        put("mode", if (background) "background" else "manual")
    }
}

internal const val COMPACT_HISTORY = VIDEO_MEMORY + """
    const general = input.id !== undefined;
    const key = general ? biliscriptCore.GENERAL_CHAT_CONTEXT_KEY : session.clipKey;
    const id = general ? input.id : __winterUuid();
    const checkOnly = !input.provider;
    const controller = new AbortController();
    const {signal} = controller;
    if (!checkOnly) __aiWaitStop().then(cancel => { if (cancel) controller.abort(); });
    try {
        if (!general) await stageVideo(key, id, input.messages, input.anchor);
        const available = input.mode === "background" || await history.canCompactConversation(key, id, input.activeSegmentId);
        if (checkOnly) return String(available);
        if (!available || signal.aborted) return "null";
        let confirm = input.confirm;
        const http = {
            supportsStreaming:true,
            async request(options) {
                signal.throwIfAborted();
                if (confirm && !await __aiConfirmCost(
                    "使用 " + input.provider.model + " 压缩对话，可能产生模型调用费用。原始记录会保留。"
                )) controller.abort();
                confirm = false;
                signal.throwIfAborted();
                return biliscriptCore.http.request({...options, signal});
            }
        };
        const anchor = await biliscriptCore.compactConversation.call(
            {http}, {clipKey:key, conversationId:id, activeSegmentId:input.activeSegmentId},
            {provider:input.provider}, input.mode
        );
        if (!anchor || signal.aborted || !__aiComplete()) return "null";
        return await history.patchSummaryAnchor(key, id, anchor, input.activeSegmentId) ? JSON.stringify(anchor) : "null";
    } catch (error) {
        if (signal.aborted) return "null";
        throw error;
    } finally {
        if (!checkOnly) __aiComplete();
        if (!general) await history.deleteConversation(key, id);
    }
"""
