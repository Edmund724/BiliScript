package com.biliscript.android

import android.media.MediaDataSource
import com.biliscript.mobile.core.AudioRanges
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

private const val READ_ERROR = "音轨读取失败，请检查网络和存储空间后重试。"

internal class ProgressiveAudioSource(
    private val http: NativeHttp,
    private val url: String,
    private val directory: File
) : MediaDataSource() {
    private val lock = ReentrantLock()
    private val progress = lock.newCondition()
    private val cache = AudioRanges()
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "biliscript-audio-download") }
    private var file: RandomAccessFile? = null
    private var active: HttpExchange? = null
    private var opened = false
    private var closed = false
    @Volatile private var failed = false

    // MediaExtractor 可能把 readAt 的 IOException 转成普通的轨道结束。
    fun checkFailure() {
        if (failed) throw IOException(READ_ERROR)
    }

    private fun temporaryTrack(): RandomAccessFile {
        val path = File.createTempFile("biliscript-audio-", ".m4s", directory)
        val track = try {
            RandomAccessFile(path, "rw")
        } catch (error: IOException) {
            path.delete()
            throw error
        }
        if (path.delete()) return track
        track.close()
        throw IOException(READ_ERROR)
    }

    private fun fetch(position: Long) {
        active?.close()
        val exchange = HttpExchange()
        active = exchange
        val range = cache.begin(position)
        worker.execute {
            try {
                http.openMedia(exchange, url, range).use { response ->
                    val body = response.body
                    val declared = response.header("Content-Length")?.toLong()
                    val length = body.contentLength().takeIf { it >= 0 }
                    require(declared == null || length == null || declared == length)
                    require(response.headers("Content-Range").size <= 1)
                    lock.withLock {
                        if (active !== exchange) return@execute
                        cache.accept(response.code, response.header("Content-Range"), declared ?: length,
                            response.header("Content-Encoding"))
                        opened = true
                        progress.signalAll()
                    }
                    val bytes = ByteArray(32 * 1024)
                    while (true) {
                        val count = body.source().read(bytes)
                        lock.withLock {
                            // 取消后旧连接仍可能返回在途数据。
                            if (active !== exchange) return@execute
                            if (count == -1) {
                                cache.finish()
                                active = null
                                progress.signalAll()
                                return@execute
                            }
                            cache.append(count) { offset ->
                                val track = checkNotNull(file)
                                track.seek(offset)
                                track.write(bytes, 0, count)
                            }
                            progress.signalAll()
                        }
                    }
                }
            } catch (_: Exception) {
                lock.withLock {
                    if (active === exchange) {
                        failed = true
                        progress.signalAll()
                    }
                }
            } finally {
                exchange.close()
            }
        }
    }

    private fun awaitProgress() {
        progress.await()
        check(!closed)
        checkFailure()
    }

    // 同一时间只响应一个解封装请求。等待网络时释放文件锁，允许下载和取消继续。
    private inline fun <T> read(block: (RandomAccessFile) -> T): T = synchronized(this) {
        lock.withLock {
            checkFailure()
            try {
                check(!closed)
                if (file == null) {
                    file = temporaryTrack()
                    fetch(0)
                }
                while (!opened) awaitProgress()
                block(checkNotNull(file))
            } catch (_: Exception) {
                failed = true
                throw IOException(READ_ERROR)
            }
        }
    }

    override fun getSize(): Long = read { cache.size }

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        return read { track ->
            require(position >= 0 && size > 0 && offset >= 0 && offset <= buffer.size - size)
            var copied = 0
            while (copied < size) {
                val at = position + copied
                if (cache.size >= 0 && at >= cache.size) break
                val count = minOf(cache.available(at).toInt(), size - copied)
                if (count > 0) {
                    track.seek(at)
                    track.readFully(buffer, offset + copied, count)
                    copied += count
                } else {
                    if (cache.needsRequest(at)) fetch(at)
                    awaitProgress()
                }
            }
            if (copied > 0) copied else -1
        }
    }

    override fun close() {
        lock.withLock {
            if (closed) return
            closed = true
            progress.signalAll()
            active?.close()
            active = null
            worker.shutdownNow()
            file?.close()
            file = null
        }
    }
}
