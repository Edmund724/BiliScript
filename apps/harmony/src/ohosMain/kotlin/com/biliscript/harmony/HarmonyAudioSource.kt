@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import cnames.structs.OH_AVBuffer
import cnames.structs.OH_AVSource
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import platform.AVCodecKit.AVSource.OH_AVSource_Destroy
import platform.AVCodecKit.CodecBase.OH_AVDataSourceExt
import platform.AVCodecKit.Core.OH_AVBuffer_GetAddr
import platform.AVCodecKit.Core.OH_AVBuffer_GetCapacity
import platform.posix.*

private const val RANGE_BYTES = 128 * 1024
private const val MAX_TRACK_BYTES = 512L * 1024 * 1024
private val rangePattern = Regex("""bytes (\d+)-(\d+)/(\d+)""")
private val mediaUrl = Regex("""https://([a-zA-Z0-9.-]+)/[^\s\\#]*""")
private typealias CreateSource = CFunction<(CPointer<OH_AVDataSourceExt>, COpaquePointer) -> CPointer<OH_AVSource>?>

private fun allowedMedia(url: String): Boolean {
    val host = mediaUrl.matchEntire(url)?.groupValues?.get(1)?.lowercase() ?: return false
    if (url.any(Char::isISOControl) || host == "mcdn.bilivideo.cn" || host.endsWith(".mcdn.bilivideo.cn")) return false
    return host.endsWith(".bilivideo.com") || host.endsWith(".bilivideo.cn") || host.endsWith(".akamaized.net")
}

// AVSource 可能在解封装线程随机读文件头和索引。每个音轨独占一个窗口，串行复用相邻读请求。
internal class HarmonyAudioSource private constructor(private val url: String, private val job: Job) {
    private val lock = Mutex()
    private var size = 0L
    private var start = 0L
    private var data = byteArrayOf()
    var ranges = 0
        private set
    var failure: Throwable? = null
        private set

    private suspend fun fetch(position: Long) = coroutineScope {
        val end = minOf(position + RANGE_BYTES - 1, if (size > 0) size - 1 else MAX_TRACK_BYTES - 1)
        val call = RcpCall()
        val headers = mapOf("Referer" to "https://www.bilibili.com/", "Range" to "bytes=$position-$end")
        ranges++
        call.start(this, url, "GET", headers, null, 20_000u)
        try {
            val head = call.head.await()
            check(head.status == 206) { "音轨分段请求失败，状态码为 " + head.status }
            val fields = checkNotNull(rangePattern.matchEntire(head.contentRange.orEmpty())).groupValues
            val total = fields[3].toLong()
            check(total in 1..MAX_TRACK_BYTES && (size == 0L || size == total))
            val last = minOf(end, total - 1)
            check(fields[1].toLong() == position && fields[2].toLong() == last && last >= position)
            val bytes = ByteArray((last - position + 1).toInt())
            var written = 0
            while (true) {
                val chunk = call.read() ?: break
                check(chunk.size <= bytes.size - written)
                chunk.copyInto(bytes, written)
                written += chunk.size
            }
            check(written == bytes.size) { "音轨分段不完整，请重试。" }
            size = total
            start = position
            data = bytes
        } finally {
            call.cancel()
        }
    }

    private fun read(buffer: CPointer<OH_AVBuffer>?, length: Int, position: Long): Int = try {
        runBlocking(job) {
            lock.withLock {
                ensureActive()
                check(length > 0 && position >= 0)
                if (position >= size) return@withLock -1
                val count = minOf(length, OH_AVBuffer_GetCapacity(buffer), (size - position).toInt())
                check(count > 0)
                val addr = checkNotNull(OH_AVBuffer_GetAddr(buffer))
                var copied = 0
                while (copied < count) {
                    val cursor = position + copied
                    if (cursor < start || cursor >= start + data.size) fetch(cursor)
                    val offset = (cursor - start).toInt()
                    val n = minOf(count - copied, data.size - offset)
                    data.usePinned { memcpy(addr + copied, it.addressOf(offset), n.toULong()) }
                    copied += n
                }
                count
            }
        }
    } catch (error: Throwable) {
        failure = error
        -2
    }

    suspend fun useSource(block: suspend (CPointer<OH_AVSource>) -> Unit) = memScoped {
        val library = checkNotNull(dlopen("libnative_media_avsource.so", RTLD_NOW))
        defer { dlclose(library) }
        // API 20 才能传入独立的用户上下文，旧系统须能加载阅读器。
        val create = checkNotNull(dlsym(library, "OH_AVSource_CreateWithDataSourceExt")) {
            "音轨解码需要 HarmonyOS API 20 或更高版本。"
        }.reinterpret<CreateSource>()
        val ref = StableRef.create(this@HarmonyAudioSource)
        defer { ref.dispose() }
        val input = alloc<OH_AVDataSourceExt> {
            size = this@HarmonyAudioSource.size
            readAt = staticCFunction { buffer, length, position, user ->
                user!!.asStableRef<HarmonyAudioSource>().get().read(buffer, length, position)
            }
        }
        val source = checkNotNull(create(input.ptr, ref.asCPointer())) { "无法解析音轨，请重新打开视频。" }
        defer { OH_AVSource_Destroy(source) }
        block(source)
    }

    companion object {
        suspend fun open(urls: List<String>, routes: Map<String, String>): HarmonyAudioSource {
            for (url in urls.distinct().filter(::allowedMedia)) {
                val transport = if (routes.isEmpty()) url else {
                    val route = routes.entries.firstOrNull { url.startsWith(it.key + "/") } ?: continue
                    route.value + url.removePrefix(route.key)
                }
                val context = currentCoroutineContext()
                context.ensureActive()
                val source = HarmonyAudioSource(transport, context.job)
                try {
                    source.fetch(0)
                    return source
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    context.ensureActive()
                }
            }
            error("无法分段读取音轨，请检查网络并重新打开视频。")
        }
    }
}
