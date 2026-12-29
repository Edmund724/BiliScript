@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.core.*
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import kotlinx.serialization.json.*
import platform.CryptoArchitectureKit.CryptoCommonApi.*
import platform.posix.*

// MAC 从 API 20 提供，延迟绑定以保留低版本设备的阅读能力。
private typealias CreateContext = CFunction<(CPointer<ByteVar>, CPointer<COpaquePointerVar>) -> Int>
private typealias SetDigest = CFunction<(COpaquePointer, UInt, CPointer<Crypto_DataBlob>) -> Int>
private typealias ConvertKey = CFunction<(COpaquePointer, CPointer<Crypto_DataBlob>, CPointer<COpaquePointerVar>) -> Int>
private typealias InitMac = CFunction<(COpaquePointer, COpaquePointer) -> Int>
private typealias MacData = CFunction<(COpaquePointer, CPointer<Crypto_DataBlob>) -> Int>
private typealias ReleaseContext = CFunction<(COpaquePointer) -> Unit>

private fun hmac(digest: String, key: ByteArray, message: ByteArray): ByteArray = memScoped {
    val lib = checkNotNull(dlopen("libohcrypto.so", RTLD_NOW))
    defer { dlclose(lib) }
    fun symbol(name: String) = checkNotNull(dlsym(lib, "OH_Crypto$name"))
    fun blob(bytes: ByteArray) = alloc<Crypto_DataBlob> {
        val pinned = bytes.pin()
        defer { pinned.unpin() }
        data = pinned.addressOf(0).reinterpret()
        len = bytes.size.toULong()
    }.ptr
    fun context(type: String, create: (CPointer<COpaquePointerVar>) -> Int): COpaquePointer {
        val out = alloc<COpaquePointerVar>()
        out.value = null
        val destroy = symbol(type + "_Destroy").reinterpret<ReleaseContext>()
        check(create(out.ptr) == 0)
        val result = checkNotNull(out.value)
        defer { destroy(result) }
        return result
    }
    val gen = context("SymKeyGenerator") {
        symbol("SymKeyGenerator_Create").reinterpret<CreateContext>()(("HMAC|" + digest).cstr.ptr, it)
    }
    val handle = context("SymKey") {
        symbol("SymKeyGenerator_Convert").reinterpret<ConvertKey>()(gen, blob(key), it)
    }
    val mac = context("Mac") { symbol("Mac_Create").reinterpret<CreateContext>()("HMAC".cstr.ptr, it) }
    val name = blob((digest + "\u0000").encodeToByteArray())
    check(symbol("Mac_SetParam").reinterpret<SetDigest>()(mac, 0u, name) == 0)
    check(symbol("Mac_Init").reinterpret<InitMac>()(mac, handle) == 0)
    check(symbol("Mac_Update").reinterpret<MacData>()(mac, blob(message)) == 0)
    val result = alloc<Crypto_DataBlob> { data = null; len = 0uL }
    check(symbol("Mac_Final").reinterpret<MacData>()(mac, result.ptr) == 0)
    defer { OH_Crypto_FreeDataBlob(result.ptr) }
    check(result.len == if (digest == "SHA1") 20uL else 32uL)
    checkNotNull(result.data).readBytes(result.len.toInt())
}

private const val APP_REFERENCE = "1000000000"
private const val FLASH_ADDRESS = "https://asr.cloud.tencent.com/asr/flash/v1/$APP_REFERENCE?"

// worker 编排签名步骤，只持有一次性引用。真实凭据和签名始终在宿主侧使用。
internal class HarmonyTranscriptionTencent(private val ref: String, raw: String) {
    private val account = decodeTencentCredentialsJson(raw)
    private class Key(val bytes: ByteArray, val next: String, val date: String)
    private class Ticket(val value: String, val target: String)
    private val keys = mutableMapOf<String, Key>()
    private val tickets = mutableMapOf<String, Ticket>()

    init {
        require(account.secretId.matches(Regex("[A-Za-z0-9_-]+")) && account.secretKey.isNotBlank())
        require(account.appId.all { it in '0'..'9' })
    }

    fun references() = encodeTencentCredentialsJson(ref, ref, if (account.appId.isEmpty()) "" else APP_REFERENCE)

    fun install(js: JsRuntimePort) {
        js.function("__winterHmac") { sign(it[0] as ByteArray, it[1] as ByteArray) }
        js.function("__winterHmacSha1") {
            val request = (it[1] as ByteArray).decodeToString(throwOnInvalidSequence = true)
            require((it[0] as ByteArray).contentEquals(ref.encodeToByteArray()) && account.appId.isNotEmpty())
            val url = "https://" + request.removePrefix("POST")
            require(request.startsWith("POST") && url.startsWith(FLASH_ADDRESS) && "&secretid=$ref&" in url)
            val signature = hmac("SHA1", account.secretKey.encodeToByteArray(), realAddress(request).encodeToByteArray())
            val token = token().copyOf(20)
            tickets[Base64.encode(token)] = Ticket(Base64.encode(signature), url)
            token
        }
    }

    private fun token() = Uuid.random().toByteArray() + Uuid.random().toByteArray()

    private fun sign(raw: ByteArray, message: ByteArray): ByteArray {
        val text = message.decodeToString(throwOnInvalidSequence = true)
        val token = token()
        val handle = token.toHexString()
        if (raw.contentEquals("TC3$ref".encodeToByteArray())) {
            require(text.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")))
            val date = hmac("SHA256", ("TC3" + account.secretKey).encodeToByteArray(), message)
            keys[handle] = Key(date, "asr", text)
            return token
        }
        val old = checkNotNull(keys.remove(raw.toHexString()))
        try {
            if (old.next.isNotEmpty()) {
                require(text == old.next)
                val next = if (text == "asr") "tc3_request" else ""
                keys[handle] = Key(hmac("SHA256", old.bytes, message), next, old.date)
            } else {
                val parts = text.split('\n')
                require(parts.size == 4 && parts[0] == "TC3-HMAC-SHA256" && parts[1].toLongOrNull() != null &&
                    parts[2] == old.date + "/asr/tc3_request")
                tickets[handle] = Ticket(hmac("SHA256", old.bytes, message).toHexString(), parts[1])
            }
        } finally {
            old.bytes.fill(0)
        }
        return token
    }

    private fun realAddress(url: String) = url.replace("/$APP_REFERENCE?", "/" + account.appId + "?")
        .replace("&secretid=$ref&", "&secretid=" + account.secretId + "&")

    fun authorize(url: String, headers: JsonObject): TranscriptionTarget {
        val auth = headers.getValue("Authorization").jsonPrimitive.content
        if (url.startsWith(FLASH_ADDRESS)) {
            val ticket = checkNotNull(tickets.remove(auth))
            require(ticket.target == url)
            return TranscriptionTarget(realAddress(url), mapOf(
                "Authorization" to ticket.value, "Content-Type" to "application/octet-stream"
            ))
        }
        require(url == "$HARMONY_TENCENT_ASR_BASE/" && auth.startsWith("TC3-HMAC-SHA256 Credential=$ref/"))
        val handle = auth.substringAfterLast("Signature=")
        val ticket = checkNotNull(tickets.remove(handle))
        val action = headers.getValue("X-TC-Action").jsonPrimitive.content
        require(action == "CreateRecTask" || action == "DescribeTaskStatus")
        require(headers.optRawString("X-TC-Timestamp") == ticket.target && auth.none(Char::isISOControl))
        val prefix = auth.removeSuffix(handle).replace("Credential=$ref/", "Credential=" + account.secretId + "/")
        return TranscriptionTarget(url, mapOf(
            "Authorization" to prefix + ticket.value, "Content-Type" to "application/json; charset=utf-8",
            "X-TC-Action" to action, "X-TC-Timestamp" to ticket.target, "X-TC-Version" to "2019-06-14"
        ))
    }
}
