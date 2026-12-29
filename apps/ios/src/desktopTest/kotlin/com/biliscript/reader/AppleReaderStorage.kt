package com.biliscript.reader

import com.biliscript.mobile.core.JsRuntimePort
import com.biliscript.mobile.reader.DerivedCacheArchive
import com.biliscript.mobile.reader.MemoryStorage
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal suspend fun withAppleReaderStorage(
    storage: MemoryStorage, source: ReaderSource = Replay(::asset) { yield() }, block: suspend (CoreReader) -> Unit
) {
    Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
        val reader = CoreReader(thread, source, ::installPlatform, storage = storage)
        try {
            block(reader)
        } finally {
            reader.close()
        }
    }
}

class AppleReaderStorageTest {
    private class Archive : DerivedCacheArchive {
        private val saved = mutableMapOf<String, JsonObject>()
        override fun readDerived(key: String) = saved[key]?.string("json")
        override fun derivedMetadata() = JsonArray(saved.values.map { JsonObject(it - "json") }).toString()
        override fun touchDerived(key: String, nowMs: Long) {
            val entry = saved[key] ?: return
            saved[key] = JsonObject(entry + ("lastUsedAtMs" to JsonPrimitive(nowMs)))
        }
        override fun updateDerived(rows: String, removed: String): Boolean {
            Json.decodeFromString<List<String>>(removed).forEach(saved::remove)
            Json.parseToJsonElement(rows).jsonArray.forEach { saved[it.jsonObject.string("key")] = it.jsonObject }
            return true
        }
    }

    @Test fun mainReaderCommitsOnEntryAndRestoresBothTracksOfflineInANewEngine() = runBlocking {
        val archive = Archive()
        val reading = MemoryStorage(cache = archive, deferCacheWrites = true)
        val live = Replay(::asset) { yield() }
        withAppleReaderStorage(reading, object : ReaderSource by live {}) { reader ->
            val clip = reader.open()
            assertFalse(clip.offline)
            assertEquals(69, clip.tracks.first().cues.size)
            assertEquals("[]", archive.derivedMetadata())
            reading.flushDerived()
            assertEquals(51, reader.loadTrack(clip.tracks.single { it.code == live.englishId }).cues.size)
        }
        val offline = Replay(::asset, fixture = { _, _ -> error("网络不可用") }) { yield() }
        val resumed = MemoryStorage(cache = archive, deferCacheWrites = true)
        withAppleReaderStorage(resumed, object : ReaderSource by offline {}) { reader ->
            val restored = reader.open()
            resumed.flushDerived()
            assertTrue(restored.offline)
            assertEquals(69, restored.tracks.first().cues.size)
            val english = reader.loadTrack(restored.tracks.single { it.code == live.englishId })
            assertEquals(51, english.cues.size)
            assertTrue(english.cues[1].content.contains("EN-5"))
        }
        withAppleReaderStorage(MemoryStorage(), object : ReaderSource by offline {}) { reader ->
            assertTrue(runCatching { reader.open() }.isFailure)
        }
    }

    @Test fun accountSessionCanRevokeButCannotReplaceAnonymousOfflineReading() = runBlocking {
        val archive = Archive()
        val live = Replay(::asset) { yield() }
        val anonymous = object : ReaderSource by live {}
        withAppleReaderStorage(MemoryStorage(cache = archive), anonymous) { reader ->
            assertEquals(69, reader.open().tracks.first().cues.size)
        }
        val loggedIn = object : ReaderSource by live {
            override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) {
                live.bind(js, generationModel)
                js.function("__httpHasBiliSession") { true }
            }
        }
        withAppleReaderStorage(MemoryStorage(invalidation = archive), loggedIn) { reader ->
            assertEquals(69, reader.open().tracks.first().cues.size)
        }
        val offline = Replay(::asset, fixture = { _, _ -> error("网络不可用") }) { yield() }
        withAppleReaderStorage(MemoryStorage(cache = archive), object : ReaderSource by offline {}) { reader ->
            assertTrue(runCatching { reader.open() }.isFailure)
        }
    }
}
