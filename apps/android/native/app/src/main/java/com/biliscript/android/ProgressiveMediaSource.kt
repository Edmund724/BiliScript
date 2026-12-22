package com.biliscript.android

import android.media.MediaDataSource
import android.util.LruCache
import okhttp3.ResponseBody
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

private const val READ_ERROR = "媒体分段读取失败，请检查网络后重新获取视频。"
private const val PAGE_BYTES = 256 * 1024
private val contentRange = Regex("""bytes (\d+)-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)

internal class ProgressiveMediaSource(
    private val http: NativeHttp,
    private val url: String,
    private val audioCacheDir: File? = null
) : MediaDataSource() {
    private val exchange = HttpExchange()
    private val pages = LruCache<Long, ByteArray>(8)
    private var total = -1L
    private var stream: SequentialAudio? = null
    @Volatile private var failed = false

    // MediaExtractor 可能把回调的 IOException 转成普通的轨道结束。
    fun checkFailure() {
        if (failed) throw IOException(READ_ERROR)
    }

    private inline fun <T> read(block: () -> T): T = synchronized(this) {
        checkFailure()
        try {
            check(!exchange.cancelled)
            if (total < 0 && stream == null) loadPage(0L)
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
            while (copied < size && position + copied < total) {
                val pos = position + copied
                val start = pos - pos % PAGE_BYTES
                val page = pages.get(start) ?: checkNotNull(loadPage(start))
                val index = (pos - start).toInt()
                val count = minOf(size - copied, page.size - index)
                page.copyInto(buffer, offset + copied, index, index + count)
                copied += count
            }
            copied
        }
    }

    private fun loadPage(start: Long): ByteArray? {
        val end = start + PAGE_BYTES - 1
        val range = start..(if (total < 0) end else minOf(end, total - 1))
        val response = http.openMedia(exchange, url, range)
        try {
            val body = checkNotNull(response.body)
            require(response.header("Content-Encoding", "identity").equals("identity", ignoreCase = true))
            val declared = response.header("Content-Length")?.toLong() ?: body.contentLength()
            require(body.contentLength() < 0 || body.contentLength() == declared)
            if (response.code == 200 && total < 0 && audioCacheDir != null) {
                require(response.header("Content-Range") == null && declared >= -1L && declared != 0L)
                total = declared
                stream = SequentialAudio(audioCacheDir, body)
                return null
            }

            require(response.code == 206)
            val value = response.headers("Content-Range").single()
            val (first, last, length) = requireNotNull(contentRange.matchEntire(value)).destructured
            val bytes = length.toLong()
            require(bytes > start && (total < 0 || bytes == total))
            require(first.toLong() == start && last.toLong() == minOf(end, bytes - 1))
            val count = minOf(PAGE_BYTES.toLong(), bytes - start)
            require(declared == -1L || declared == count)
            val data = body.source().readByteArray(count)
            require(body.source().exhausted())
            total = bytes
            pages.put(start, data)
            return data
        } finally {
            if (stream == null) response.close()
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
        exchange.cancelCall()
        synchronized(this) {
            pages.evictAll()
            stream?.close()
            stream = null
        }
    }
}
