@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import cnames.structs.OH_AVBuffer
import cnames.structs.OH_AVSource
import com.biliscript.mobile.core.AudioRanges
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import platform.AVCodecKit.AVSource.OH_AVSource_Destroy
import platform.AVCodecKit.CodecBase.OH_AVDataSourceExt
import platform.AVCodecKit.Core.OH_AVBuffer_GetAddr
import platform.AVCodecKit.Core.OH_AVBuffer_GetCapacity
import platform.posix.*

private val mediaUrl = Regex("""https://([a-zA-Z0-9.-]+)/[^\s\\#]*""")
private typealias CreateSource = CFunction<(CPointer<OH_AVDataSourceExt>, COpaquePointer) -> CPointer<OH_AVSource>?>

internal class HarmonyAudioFailure(reason: String) : IllegalStateException(reason)

private fun allowedMedia(url: String): Boolean {
    val host = mediaUrl.matchEntire(url)?.groupValues?.get(1)?.lowercase() ?: return false
    if (url.any(Char::isISOControl) || host == "mcdn.bilivideo.cn" || host.endsWith(".mcdn.bilivideo.cn")) return false
    return host.endsWith(".bilivideo.com") || host.endsWith(".bilivideo.cn") || host.endsWith(".akamaized.net")
}

private fun temporaryTrack(): CPointer<FILE> {
    val directory = checkNotNull(HarmonyHostBridge.paths.value).cacheDir
    val path = "$directory/audio-${Uuid.random()}.tmp"
    val file = fopen(path, "w+b") ?: throw HarmonyAudioFailure("无法创建临时音轨，请检查存储空间。")
    if (unlink(path) == 0) return file
    fclose(file)
    throw HarmonyAudioFailure("无法移除临时音轨。")
}

internal class HarmonyAudioSource private constructor(private val url: String, private val job: Job) {
    private val file = temporaryTrack()
    private val cache = AudioRanges()
    private val readers = Mutex()
    private val io = Mutex()
    private var changed = CompletableDeferred<Unit>()
    private var transfer: Job? = null
    private var size = 0L
    var ranges = 0
        private set
    var failure: Throwable? = null
        private set

    private fun signal() {
        changed.complete(Unit)
        changed = CompletableDeferred()
    }

    // AVSource 可以从解封装线程回查索引。换请求前先停旧下载，不能持有文件锁等待。
    private suspend fun fetch(position: Long) {
        transfer?.let {
            it.cancelAndJoin()
            // 取消期间旧请求仍可能写入目标字节。
            cache.interrupt()
            if (cache.available(position) > 0) return
        }
        val range = cache.begin(position)
        val last = if (range.last == Long.MAX_VALUE) "" else range.last.toString()
        val headers = mapOf(
            "Referer" to "https://www.bilibili.com/",
            "Range" to "bytes=$position-$last",
            "Accept-Encoding" to "identity"
        )
        ranges++
        transfer = CoroutineScope(job + Dispatchers.Default).launch {
            val call = RcpCall(backpressure = true)
            try {
                call.start(this, url, "GET", headers, null, 600_000u, 20_000u)
                val head = call.head.await()
                io.withLock {
                    cache.accept(head.status, head.contentRange, head.contentLength, head.contentEncoding)
                }
                while (true) {
                    val bytes = call.read() ?: break
                    io.withLock {
                        cache.append(bytes.size) { offset ->
                            if (fseek(file, offset, SEEK_SET) != 0) throw HarmonyAudioFailure("无法定位临时音轨。")
                            val written = bytes.usePinned { fwrite(it.addressOf(0), 1u, bytes.size.toULong(), file) }
                            if (written != bytes.size.toULong()) {
                                throw HarmonyAudioFailure("写入临时音轨失败，请检查存储空间。")
                            }
                        }
                        signal()
                    }
                }
                io.withLock {
                    cache.finish()
                    signal()
                }
            } catch (error: Throwable) {
                if (isActive) io.withLock {
                    failure = error
                    signal()
                }
            } finally {
                call.cancel()
            }
        }
    }

    private suspend fun Deferred<Unit>.awaitProgress() {
        withTimeoutOrNull(20_000L) { await() } ?: throw HarmonyAudioFailure("音轨下载超时，请检查网络。")
    }

    private suspend fun open() {
        fetch(0)
        while (true) {
            io.withLock {
                failure?.let { throw it }
                if (cache.size > 0 && cache.available(0) > 0) {
                    size = cache.size
                    return
                }
                changed
            }.awaitProgress()
        }
    }

    private suspend fun copyAvailable(addr: CPointer<ByteVar>, count: Int, offset: Long): Int {
        while (true) {
            val wait = io.withLock {
                failure?.let { throw it }
                val n = minOf(cache.available(offset).toInt(), count)
                if (n == 0) return@withLock if (cache.needsRequest(offset)) null else changed
                if (fseek(file, offset, SEEK_SET) != 0 || fread(addr, 1u, n.toULong(), file) != n.toULong()) {
                    throw HarmonyAudioFailure("读取临时音轨失败。")
                }
                return n
            }
            if (wait == null) fetch(offset) else wait.awaitProgress()
        }
    }

    private suspend fun close() = withContext(NonCancellable) {
        transfer?.cancelAndJoin()
        fclose(file)
    }

    private fun read(buffer: CPointer<OH_AVBuffer>?, length: Int, position: Long): Int = try {
        runBlocking(job) {
            readers.withLock {
                ensureActive()
                if (length <= 0 || position < 0) throw HarmonyAudioFailure("音轨读取位置 $position，长度 $length。")
                if (position >= size) return@withLock -1
                val count = minOf(length, OH_AVBuffer_GetCapacity(buffer), (size - position).toInt())
                if (count <= 0) throw HarmonyAudioFailure("音轨输入缓冲区容量不足。")
                val addr = OH_AVBuffer_GetAddr(buffer) ?: throw HarmonyAudioFailure("无法访问音轨输入缓冲区。")
                var copied = 0
                while (copied < count) {
                    copied += copyAvailable((addr + copied)!!.reinterpret(), count - copied, position + copied)
                }
                count
            }
        }
    } catch (error: Throwable) {
        failure = error
        -2
    }

    suspend fun useSource(block: suspend (CPointer<OH_AVSource>) -> Unit) = try {
        withSource(block)
    } finally {
        close()
    }

    private suspend fun withSource(block: suspend (CPointer<OH_AVSource>) -> Unit) = memScoped {
        val library = dlopen("libnative_media_avsource.so", RTLD_NOW)
            ?: throw HarmonyAudioFailure("无法加载系统解封装库。")
        defer { dlclose(library) }
        // API 20 才能传入独立的用户上下文，旧系统须能加载阅读器。
        val create = dlsym(library, "OH_AVSource_CreateWithDataSourceExt")?.reinterpret<CreateSource>()
            ?: throw HarmonyAudioFailure("音轨解码需要 HarmonyOS API 20 或更高版本。")
        val ref = StableRef.create(this@HarmonyAudioSource)
        defer { ref.dispose() }
        val input = alloc<OH_AVDataSourceExt> {
            size = this@HarmonyAudioSource.size
            readAt = staticCFunction { buffer, length, position, user ->
                user!!.asStableRef<HarmonyAudioSource>().get().read(buffer, length, position)
            }
        }
        val source = create(input.ptr, ref.asCPointer())
            ?: throw (failure ?: HarmonyAudioFailure("无法解析音轨，请重新打开视频。"))
        defer { OH_AVSource_Destroy(source) }
        block(source)
    }

    companion object {
        suspend fun open(urls: List<String>, routes: Map<String, String>): HarmonyAudioSource {
            var failure: Exception? = null
            for (url in urls.distinct().filter(::allowedMedia)) {
                val transport = if (routes.isEmpty()) url else {
                    val route = routes.entries.firstOrNull { url.startsWith(it.key + "/") } ?: continue
                    route.value + url.removePrefix(route.key)
                }
                val context = currentCoroutineContext()
                context.ensureActive()
                val source = HarmonyAudioSource(transport, context.job)
                try {
                    source.open()
                    return source
                } catch (error: Exception) {
                    source.close()
                    context.ensureActive()
                    failure = error
                }
            }
            throw IllegalStateException("无法分段读取音轨，请检查网络并重新打开视频。", failure)
        }
    }
}
