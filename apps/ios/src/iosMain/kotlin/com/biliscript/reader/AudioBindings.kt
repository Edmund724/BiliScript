@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.cinterop.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.*
import platform.CoreCrypto.CC_SHA256
import platform.Foundation.NSData
import platform.posix.memcpy
import kotlin.io.encoding.Base64
import kotlin.math.abs

interface AudioSource {
    fun open(urls: List<String>, completion: (Boolean) -> Unit)
    fun read(): NSData?
    fun close()
}

internal class Transcription(val service: ChatModel, val audio: AudioSource) {
    private var pending: ByteArray? = null
    var peak = 0.0
        private set

    fun read() {
        val data = checkNotNull(audio.read())
        require(data.length <= 1_048_576uL && data.length % 4uL == 0uL)
        peak = 0.0
        pending = ByteArray(data.length.toInt()).also { bytes ->
            if (bytes.isEmpty()) return@also
            bytes.usePinned { pinned ->
                val samples = pinned.addressOf(0).reinterpret<FloatVar>()
                memcpy(samples, data.bytes, data.length)
                for (i in 0 until bytes.size / 4) peak = maxOf(peak, abs(samples[i].toDouble()))
            }
        }
    }

    fun take() = checkNotNull(pending).also { pending = null }.asUByteArray()
}

internal fun QuickJs.installAudio(current: () -> Transcription) {
    asyncFunction("__audioOpen") { args ->
        val urls = Json.parseToJsonElement(args.single() as String).jsonArray.map { it.jsonPrimitive.content }
        val ready = CompletableDeferred<Boolean>()
        current().audio.open(urls) { ready.complete(it) }
        check(ready.await()) { "音轨读取失败" }
    }
    asyncFunction("__audioRead") { current().read() }
    function("__audioTake") { current().take() }
    function("__audioPeak") { current().peak }
    function("__audioClose") { current().audio.close() }
    // Android 的分片缓存对配置和 WAV 内容分别求摘要。
    function("__winterSha256") { args ->
        val input = (args.single() as UByteArray).asByteArray()
        UByteArray(32).also { digest ->
            input.usePinned { bytes ->
                digest.usePinned { out ->
                    CC_SHA256(if (input.isEmpty()) null else bytes.addressOf(0), input.size.toUInt(), out.addressOf(0))
                }
            }
        }
    }
    function("__winterBase64") { Base64.encode((it.single() as UByteArray).asByteArray()) }
}
