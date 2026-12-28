package com.biliscript.reader

import java.util.concurrent.Executor
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import org.junit.Assert.assertFalse
import org.junit.Test

class ReaderCloseTest {
    @Test fun closingDoesNotWaitForACompletedWorkerResultToReachThePage() {
        DesktopSession { yield() }.use { session ->
            runBlocking {
                val reader = session.reader
                reader.open()
                val callbacks = Channel<Runnable>(Channel.UNLIMITED)
                val page = Executor { callbacks.trySend(it).getOrThrow() }.asCoroutineDispatcher()
                // 页面离开后，已算好的压缩资格可能仍排在它的调度队列中。
                val available = async(page, start = CoroutineStart.UNDISPATCHED) {
                    reader.canCompact(null, TurnHistory())
                }
                val deliver = callbacks.receive()
                try {
                    withTimeout(5_000) { reader.close() }
                } finally {
                    deliver.run()
                }
                assertFalse(available.await())
            }
        }
    }
}
