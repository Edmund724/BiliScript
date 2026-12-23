package com.biliscript.android

import android.media.MediaDataSource
import android.util.LruCache
import okhttp3.ResponseBody
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

private const val READ_ERROR = "媒体分段读取失败，请检查网络后重新获取视频。"
private const val PAGE_BYTES = 1024 * 1024
private const val PAGE_CACHE_COUNT = 4
private val contentRange = Regex("""bytes (\d+)-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)

internal class ProgressiveMediaSource(
    private val http: NativeHttp,
    private val url: String,
    private val audioCacheDir: File? = null
) : MediaDataSource() {
    private val pages = LruCache<Long, ByteArray>(PAGE_CACHE_COUNT)
    private val exchanges = ConcurrentHashMap.newKeySet<HttpExchange>()
    private val prefetches = ConcurrentHashMap<Long, CompletableFuture<ByteArray>>()
    private val prefetchExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "biliscript-audio-prefetch").apply { isDaemon = true }
    }
    @Volatile private var total = -1L
    @Volatile private var closed = false
    private var stream: SequentialAudio? = null
    @Volatile private var failed = false

    // MediaExtractor 可能把回调的 IOException 转成普通的轨道结束。
    fun checkFailure() {
        if (failed) throw IOException(READ_ERROR)
    }

    private inline fun <T> read(block: () -> T): T = synchronized(this) {
        checkFailure()
        try {
            check(!closed)
            if (total < 0 && stream == null) loadInitialPage()
            block()
        } catch (_: Exception) {
            failed = true
            throw IOException(READ_ERROR)
        }
    }

    override fun getSize(): Long = read { total }

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        return read {
            if (total >= 0 && position >= total) return@read -1
            stream?.let { return@read it.readAt(position, buffer, offset, size) }
            var copied = 0
            while (copied < size && (total < 0 || position + copied < total)) {
                val pos = position + copied
                val start = pos - pos % PAGE_BYTES
                val page = pages.get(start) ?: pageAt(start)
                val index = (pos - start).toInt()
                val count = minOf(size - copied, page.size - index)
                if (count <= 0) break
                page.copyInto(buffer, offset + copied, index, index + count)
                copied += count
                maybePrefetch(start)
            }
            copied
        }
    }

    private fun loadInitialPage() {
        val exchange = HttpExchange()
        exchanges.add(exchange)
        try {
            check(!closed)
            val response = http.openMedia(exchange, url, 0L..(PAGE_BYTES - 1L))
            val body = checkNotNull(response.body)
            require(response.header("Content-Encoding", "identity").equals("identity", ignoreCase = true))
            val declared = response.header("Content-Length")?.toLong() ?: body.contentLength()
            require(body.contentLength() < 0 || body.contentLength() == declared)
            if (response.code == 200 && audioCacheDir != null) {
                require(response.header("Content-Range") == null && declared >= -1L && declared != 0L)
                total = declared
                stream = SequentialAudio(audioCacheDir, body)
                return
            }

            require(response.code == 206)
            val value = response.headers("Content-Range").single()
            val (first, last, length) = requireNotNull(contentRange.matchEntire(value)).destructured
            val bytes = length.toLong()
            require(bytes > 0 && first.toLong() == 0L && last.toLong() == minOf(PAGE_BYTES - 1L, bytes - 1))
            val count = minOf(PAGE_BYTES.toLong(), bytes)
            require(declared == -1L || declared == count)
            val data = body.source().readByteArray(count)
            require(body.source().exhausted())
            total = bytes
            pages.put(0L, data)
        } finally {
            if (stream == null) {
                exchanges.remove(exchange)
                exchange.close()
            }
        }
    }

    private fun pageAt(start: Long): ByteArray {
        pages.get(start)?.let { return it }
        val future = CompletableFuture<ByteArray>()
        val existing = prefetches.putIfAbsent(start, future)
        if (existing != null) return awaitPage(existing)
        pages.get(start)?.let { cached ->
            prefetches.remove(start, future)
            return cached
        }
        val size = total
        if (size <= 0) throw IOException(READ_ERROR)
        submitFetch(start, future, size)
        return awaitPage(future)
    }

    private fun maybePrefetch(pageStart: Long) {
        if (closed || stream != null) return
        val size = total
        if (size <= 0) return
        val nextStart = pageStart + PAGE_BYTES
        if (nextStart >= size || pages.get(nextStart) != null) return
        val future = CompletableFuture<ByteArray>()
        if (prefetches.putIfAbsent(nextStart, future) != null) return
        if (pages.get(nextStart) != null) {
            prefetches.remove(nextStart, future)
            return
        }
        submitFetch(nextStart, future, size)
    }

    private fun submitFetch(start: Long, future: CompletableFuture<ByteArray>, size: Long) {
        try {
            prefetchExecutor.execute {
                try {
                    val data = fetchPage(start, size)
                    pages.put(start, data)
                    future.complete(data)
                } catch (error: Throwable) {
                    future.completeExceptionally(error)
                } finally {
                    prefetches.remove(start, future)
                }
            }
        } catch (error: RejectedExecutionException) {
            prefetches.remove(start, future)
            future.completeExceptionally(IOException(READ_ERROR, error))
        }
    }

    private fun awaitPage(future: CompletableFuture<ByteArray>): ByteArray {
        return try {
            future.get()
        } catch (error: ExecutionException) {
            val cause = error.cause
            throw if (cause is IOException) cause else IOException(READ_ERROR, cause ?: error)
        } catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            throw IOException(READ_ERROR, error)
        } catch (error: CancellationException) {
            throw IOException(READ_ERROR, error)
        }
    }

    private fun fetchPage(start: Long, size: Long): ByteArray {
        val exchange = HttpExchange()
        exchanges.add(exchange)
        try {
            check(!closed)
            val end = minOf(start + PAGE_BYTES - 1, size - 1)
            val response = http.openMedia(exchange, url, start..end)
            val body = checkNotNull(response.body)
            require(response.header("Content-Encoding", "identity").equals("identity", ignoreCase = true))
            val declared = response.header("Content-Length")?.toLong() ?: body.contentLength()
            require(body.contentLength() < 0 || body.contentLength() == declared)
            require(response.code == 206)
            val value = response.headers("Content-Range").single()
            val (first, last, length) = requireNotNull(contentRange.matchEntire(value)).destructured
            val bytes = length.toLong()
            require(bytes > start && bytes == size)
            require(first.toLong() == start && last.toLong() == minOf(end, bytes - 1))
            val count = minOf(end - start + 1, bytes - start)
            require(declared == -1L || declared == count)
            val data = body.source().readByteArray(count)
            require(body.source().exhausted())
            return data
        } finally {
            exchanges.remove(exchange)
            exchange.close()
        }
    }

    // 忽略 Range 的音频 CDN 只建立一次连接。按需落盘已读部分供解封装器回查索引。
    private inner class SequentialAudio(dir: File, private val body: ResponseBody) : Closeable {
        private val scratch = ByteArray(32 * 1024)
        private val cache = File.createTempFile("biliscript-audio-", ".m4s", dir).let {
            try {
                RandomAccessFile(it, "rw")
            } finally {
                it.delete()
            }
        }

        fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            val end = if (total < 0) position + size else minOf(position + size, total)
            var written = cache.length()
            cache.seek(written)
            while (written < end) {
                val count = body.source().read(scratch, 0, minOf(scratch.size.toLong(), end - written).toInt())
                if (count == -1) {
                    require(total < 0)
                    total = written
                    break
                }
                cache.write(scratch, 0, count)
                written += count
            }
            if (position >= written) return -1
            cache.seek(position)
            return cache.read(buffer, offset, size)
        }

        override fun close() {
            try {
                body.close()
            } finally {
                cache.close()
            }
        }
    }

    override fun close() {
        closed = true
        val stopped = IOException(READ_ERROR)
        prefetches.values.forEach { it.completeExceptionally(stopped) }
        prefetches.clear()
        prefetchExecutor.shutdownNow()
        exchanges.toList().forEach { exchange ->
            runCatching { exchange.close() }
        }
        exchanges.clear()
        synchronized(this) {
            pages.evictAll()
            stream?.close()
            stream = null
        }
    }
}
