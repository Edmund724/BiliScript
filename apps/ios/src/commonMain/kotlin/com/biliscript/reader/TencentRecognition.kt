package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import kotlinx.serialization.json.*
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid

private const val APP_REFERENCE = "1000000000"

internal fun ChatModel.tencentReferences(): String {
    if (apiKey.isEmpty()) return ""
    val key = apiKey.asObject()
    require(key.string("secretId").isNotBlank() && key.string("secretKey").isNotBlank())
    val app = key["appId"]?.jsonPrimitive?.content.orEmpty()
    return buildJsonObject {
        put("secretId", credentialRef)
        put("secretKey", credentialRef)
        if (app.isNotEmpty()) {
            require(app.all { it in '0'..'9' })
            put("appId", APP_REFERENCE)
        }
    }.toString()
}

internal typealias Hmac = (sha1: Boolean, key: ByteArray, message: ByteArray) -> ByteArray

// TS 负责构建腾讯云签名串与请求，原生 HMAC 端口只返回一次性引用。
// 派生密钥、真实 AppID、SecretId 和签名只在发往指定服务的原生请求中使用。
internal class TencentRecognition(private val account: ChatModel, private val hmac: Hmac) {
    private val key = account.apiKey.asObject()
    private val id = key.string("secretId")
    private val secret = key.string("secretKey")
    private val app = key["appId"]?.jsonPrimitive?.content.orEmpty()
    private val ref = account.credentialRef
    private class Key(val bytes: ByteArray, val next: String, val date: String)
    private class Ticket(val auth: String, val target: String)
    private val keys = mutableMapOf<String, Key>()
    private val tickets = mutableMapOf<String, Ticket>()

    init {
        require(account.baseUrl == TENCENT_STANDARD && account.recognitionType == "tencent-asr")
        require(id.matches(Regex("[A-Za-z0-9_-]+")) && secret.isNotBlank() && app.all { it in '0'..'9' })
    }

    fun sign(sha1: Boolean, raw: ByteArray, message: ByteArray): ByteArray {
        val text = message.decodeToString(throwOnInvalidSequence = true)
        val token = Uuid.random().toByteArray() + Uuid.random().toByteArray()
        if (sha1) {
            require(raw.contentEquals(ref.encodeToByteArray()) && app.isNotEmpty())
            val address = "$TENCENT_FLASH/asr/flash/v1/$APP_REFERENCE?"
            val path = address.removePrefix("https://")
            require(text.startsWith("POST$path") && text.contains("&secretid=$ref&"))
            val bytes = hmac(true, secret.encodeToByteArray(), realAddress(text).encodeToByteArray())
            val signed = token.copyOf(20)
            tickets[Base64.encode(signed)] = Ticket(Base64.encode(bytes), "https://" + text.removePrefix("POST"))
            return signed
        }
        val handle = token.toHexString()
        if (raw.contentEquals("TC3$ref".encodeToByteArray())) {
            require(text.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")))
            keys[handle] = Key(hmac(false, ("TC3" + secret).encodeToByteArray(), message), "asr", text)
            return token
        }
        val previous = checkNotNull(keys.remove(raw.toHexString()))
        try {
            if (previous.next.isNotEmpty()) {
                require(text == previous.next)
                val next = if (text == "asr") "tc3_request" else ""
                keys[handle] = Key(hmac(false, previous.bytes, message), next, previous.date)
            } else {
                val fields = text.split('\n')
                require(fields.size == 4 && fields[0] == "TC3-HMAC-SHA256" && fields[1].toLongOrNull() != null &&
                    fields[2] == previous.date + "/asr/tc3_request")
                val signature = hmac(false, previous.bytes, message).toHexString()
                tickets[handle] = Ticket(signature, fields[1])
            }
        } finally {
            previous.bytes.fill(0)
        }
        return token
    }

    private fun realAddress(address: String) =
        address.replace("/$APP_REFERENCE?", "/$app?").replace("&secretid=$ref&", "&secretid=$id&")

    fun request(url: String, method: String, headers: JsonObject): NativeRequest {
        require(method == "POST")
        val auth = headers.string("Authorization")
        if (url.startsWith("$TENCENT_FLASH/asr/flash/v1/$APP_REFERENCE?")) {
            val ticket = checkNotNull(tickets.remove(auth))
            require(ticket.target == url)
            return NativeRequest(realAddress(url), mapOf(
                "Authorization" to ticket.auth, "Content-Type" to "application/octet-stream"
            ))
        }
        require(url == "$TENCENT_STANDARD/" && auth.startsWith("TC3-HMAC-SHA256 Credential=$ref/"))
        val handle = auth.substringAfterLast("Signature=")
        val ticket = checkNotNull(tickets.remove(handle))
        val action = headers.string("X-TC-Action")
        require(action == "CreateRecTask" || action == "DescribeTaskStatus")
        require(headers.string("X-TC-Timestamp") == ticket.target && auth.validHeader())
        return NativeRequest(url, mapOf(
            "Authorization" to auth.removeSuffix(handle).replace("Credential=$ref/", "Credential=$id/") + ticket.auth,
            "Content-Type" to "application/json; charset=utf-8", "X-TC-Action" to action,
            "X-TC-Timestamp" to ticket.target, "X-TC-Version" to "2019-06-14"
        ))
    }
}

@OptIn(ExperimentalUnsignedTypes::class)
internal fun QuickJs.bindRecognitionHmac(active: () -> TencentRecognition?) {
    fun bind(name: String, sha1: Boolean) {
        function(name) { args ->
            val key = (args[0] as UByteArray).asByteArray()
            val data = (args[1] as UByteArray).asByteArray()
            checkNotNull(active()).sign(sha1, key, data).asUByteArray()
        }
    }
    bind("__winterHmac", false)
    bind("__winterHmacSha1", true)
}
