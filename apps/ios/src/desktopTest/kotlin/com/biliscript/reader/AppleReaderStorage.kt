package com.biliscript.reader

import com.biliscript.mobile.reader.MemoryStorage
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.yield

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
