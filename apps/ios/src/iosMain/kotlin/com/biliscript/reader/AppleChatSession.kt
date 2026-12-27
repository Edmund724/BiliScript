package com.biliscript.reader

import kotlinx.coroutines.*

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal class AppleChatSession(
    private val entry: VideoEntry,
    archive: VideoArchive,
    parent: CoroutineScope,
    elapsed: () -> Long,
    offline: Boolean
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    private val source = if (offline) Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = { yield() }
    ) else PublicVideo()
    private val thread = newSingleThreadContext("BiliScript-GeneralChat")
    private val reader = CoreReader(thread, source, ::installAppleBindings, archive)
    val conversations = GeneralConversations(reader, scope, elapsed)

    init {
        refreshModel()
    }

    fun refreshModel() {
        if (source is PublicVideo) configure(entry.models(false).readModels()?.current)
    }

    fun configure(model: ChatModel?) {
        if (source !is PublicVideo || source.model === model || model?.matches(source.model) == true) return
        conversations.current.stop()
        source.model = model
    }

    fun open(id: String) = scope.launch { conversations.open(id) }
    fun delete(id: String) = scope.launch { conversations.delete(id) }

    fun close() {
        conversations.current.stop()
        scope.cancel()
        if (source is PublicVideo) source.close()
        CoroutineScope(Dispatchers.Default).launch {
            try {
                scope.coroutineContext.job.join()
                reader.close()
            } finally {
                thread.close()
            }
        }
    }
}
