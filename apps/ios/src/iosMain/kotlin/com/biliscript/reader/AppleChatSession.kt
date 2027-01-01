package com.biliscript.reader

import com.biliscript.mobile.reader.ChatStore
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.MemoryStorage
import kotlinx.coroutines.*

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
internal class AppleChatSession(
    private val entry: VideoEntry,
    archive: VideoArchive?,
    parent: CoroutineScope,
    elapsed: () -> Long,
    offline: Boolean,
    account: AppleBiliAccount?,
    chatTranscript: ChatTranscript?, store: ChatStore?
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    private val source = if (offline) Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = { yield() }
    ) else PublicVideo(entry = entry)
    private val thread = newSingleThreadContext("BiliScript-GeneralChat")
    private val reader = CoreReader(
        thread, source, ::installAppleBindings, generalChat = true,
        storage = MemoryStorage(archive, (archive as? AppleCacheStore)?.sessionCache(), store = store)
    )
    val conversations = GeneralConversations(reader, scope, elapsed)

    init {
        if (!offline) {
            reader.taskHost = (entry as? TaskEntry)?.taskHost()
            reader.accountLibrary = { account?.library }
            reader.chatTranscript = chatTranscript
        }
        refreshModel()
    }

    fun refreshModel() {
        reader.chatSettings = appleChatSettings()
        if (source !is PublicVideo) return
        reader.chatHistoryLimit = appleChatHistoryLimit()
        source.configure(entry.models(false).readModels())
        reader.stopIfRevoked()
    }

    fun open(id: String) = scope.launch {
        if (id.startsWith("chat:")) conversations.open(id.removePrefix("chat:"))
        else conversations.selectSegment(id)
    }
    fun delete(id: String) = scope.launch { conversations.delete(id) }

    fun close() {
        conversations.current.stop()
        reader.stop()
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
