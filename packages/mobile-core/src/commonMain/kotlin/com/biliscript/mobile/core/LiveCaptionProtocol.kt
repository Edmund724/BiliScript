package com.biliscript.mobile.core

import kotlin.math.floor
import kotlin.math.roundToInt
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

internal const val BAILIAN_ASR_REALTIME_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference"
internal const val BAILIAN_ASR_REALTIME_DEFAULT_MODEL = "paraformer-realtime-v2"
internal const val TENCENT_ASR_REALTIME_URL = "wss://asr.cloud.tencent.com/asr/v2"
internal const val TENCENT_ASR_REALTIME_DEFAULT_ENGINE = "16k_zh"
private const val OPENAI_REALTIME_INPUT_RATE = 24000
private const val OPENAI_COMMIT_INTERVAL_BYTES = 16000 * 2 * 8

internal data class LiveCaptionProviderMeta(
    val presetId: String,
    val baseUrl: String,
    val model: String
)

internal sealed class LiveCaptionFrame {
    data class Text(val text: String) : LiveCaptionFrame()
    data class Binary(val bytes: ByteArray) : LiveCaptionFrame()
}

internal sealed class LiveCaptionEvent {
    data object Ready : LiveCaptionEvent()
    data class Interim(val text: String, val id: String?) : LiveCaptionEvent()
    data class Final(val text: String, val id: String?) : LiveCaptionEvent()
    data class Error(val message: String, val retryable: Boolean, val code: String) : LiveCaptionEvent()
}

internal data class LiveCaptionMessageResult(
    val events: List<LiveCaptionEvent>,
    val outgoing: List<String>
)

internal interface LiveCaptionDriver {
    val url: String
    val authorization: String?
    val readyOnOpen: Boolean
    val initialMessages: List<String>
    val stopMessage: String?

    fun encodeAudio(pcm: ByteArray): List<LiveCaptionFrame>
    fun handleMessage(text: String): LiveCaptionMessageResult
    fun handleClose(code: Int, reason: String = ""): LiveCaptionEvent.Error
}

private val authErrorRegex = Regex("""鉴权|密钥|auth|forbidden|invalid.?key|token|signature""", RegexOption.IGNORE_CASE)
private val rateErrorRegex = Regex("""并发|额度|资源包|欠费|quota|rate.limit|throttl|balance|billing""", RegexOption.IGNORE_CASE)
private val transientErrorRegex = Regex(
    """internal|server[_ ]?error|service unavailable|temporar|timeout|timed out|overload|try again|503|502|504""",
    RegexOption.IGNORE_CASE
)
private val retryableMsgRegex = Regex(
    """timeout|timed out|network|fetch|连接|断开|重连|temporar|503|502|504""",
    RegexOption.IGNORE_CASE
)
private val openAiFallbackRegex = Regex(
    """unknown.*type|unknown event|unsupported|session\.update|invalid.*session""",
    RegexOption.IGNORE_CASE
)
private val secretQueryParamRegex = Regex(
    """^(?:key|api[_-]?key|token|access[_-]?token|secret|secret[_-]?key|signature|sig|auth|authorization|password|passwd|pwd|x-api-key)$""",
    RegexOption.IGNORE_CASE
)
private val loopbackHosts = setOf("localhost", "127.0.0.1", "[::1]", "::1")

private fun JsonObject.str(key: String): String =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()

private fun JsonObject.obj(key: String): JsonObject? = get(key) as? JsonObject

private fun parseJsonObject(text: String): JsonObject? =
    runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()

private fun classifyCaptionFailure(message: String, retryable: Boolean?): LiveCaptionEvent.Error {
    val isRetryable = retryable ?: retryableMsgRegex.containsMatchIn(message)
    return when {
        authErrorRegex.containsMatchIn(message) ->
            LiveCaptionEvent.Error("实时识别鉴权失败，请检查平台凭据。", false, "auth")
        rateErrorRegex.containsMatchIn(message) ->
            LiveCaptionEvent.Error("实时识别额度或并发受限，请检查平台用量。", false, "rate-limit")
        else -> LiveCaptionEvent.Error(
            if (isRetryable) "实时识别服务暂时不可用，请稍后重试。" else "实时识别请求失败，请检查模型、协议和服务开通状态。",
            isRetryable,
            if (isRetryable) "network" else "unknown"
        )
    }
}

private fun describeCloseError(code: Int, reason: String): LiveCaptionEvent.Error {
    val cleanReason = reason.trim()
    val (msg, retryable) = when (code) {
        1008, 4002, 4401, 4403 -> "鉴权失败，请检查平台密钥或签名配置。" to false
        4003, 4004, 4005, 4006, 4029, 4429, 4432 -> "平台额度或并发受限，请检查配额后重试。" to false
        1002, 1003, 1009, 1010, 4000, 4001, 4007 -> (cleanReason.ifEmpty { "平台协议错误，请检查流式配置。" }) to false
        else -> (if (cleanReason.isNotEmpty()) "连接已断开：$cleanReason" else "连接已断开，请检查网络后重试。") to true
    }
    return classifyCaptionFailure(msg, retryable)
}

private fun errorMessageFromRecord(obj: JsonObject, fallback: String): String {
    val error = obj.obj("error")
    val header = obj.obj("header")
    val message = obj.str("message")
        .ifEmpty { obj.str("error_message") }
        .ifEmpty { error?.str("message").orEmpty() }
        .ifEmpty { header?.str("error_message").orEmpty() }
        .ifEmpty { obj.str("msg") }
    val code = obj.str("code")
        .ifEmpty { header?.str("error_code").orEmpty() }
        .ifEmpty { error?.str("code").orEmpty() }
        .ifEmpty { error?.str("type").orEmpty() }
    return when {
        message.isNotEmpty() && code.isNotEmpty() -> "$message（$code）"
        message.isNotEmpty() -> message
        code.isNotEmpty() -> code
        else -> fallback
    }
}

private fun normalizeStreamingLanguage(raw: String): String = when (raw.trim().lowercase()) {
    "zh", "en", "ja", "ko" -> raw.trim().lowercase()
    else -> "auto"
}

private fun percentEncodeComponent(value: String): String {
    val bytes = value.encodeToByteArray()
    val out = StringBuilder(bytes.size)
    for (byte in bytes) {
        val c = byte.toInt() and 0xFF
        val unreserved = (c in 'A'.code..'Z'.code) ||
            (c in 'a'.code..'z'.code) ||
            (c in '0'.code..'9'.code) ||
            c == '-'.code || c == '_'.code || c == '.'.code ||
            c == '!'.code || c == '~'.code || c == '*'.code ||
            c == '\''.code || c == '('.code || c == ')'.code
        if (unreserved) {
            out.append(c.toChar())
        } else {
            out.append('%')
            out.append("0123456789ABCDEF"[c ushr 4])
            out.append("0123456789ABCDEF"[c and 0x0F])
        }
    }
    return out.toString()
}

private data class ParsedWsUrl(
    val scheme: String,
    val hostPort: String,
    val hostname: String,
    val path: String,
    val normalized: String
)

private fun validateStreamingUrl(raw: String): ParsedWsUrl {
    val text = raw.trim()
    require(text.isNotEmpty()) { "请填写 WebSocket 地址" }
    val schemeIdx = text.indexOf("://")
    require(schemeIdx > 0) { "请输入合法的 WebSocket 地址" }
    val scheme = text.substring(0, schemeIdx).lowercase()
    require(scheme == "ws" || scheme == "wss") { "WebSocket 地址需以 ws:// 或 wss:// 开头" }
    val rest = text.substring(schemeIdx + 3)
    require('#' !in rest) { "WebSocket 地址不能包含 # 片段" }
    val queryIdx = rest.indexOf('?')
    val authorityAndPath = if (queryIdx >= 0) rest.substring(0, queryIdx) else rest
    val query = if (queryIdx >= 0) rest.substring(queryIdx + 1) else ""
    val slashIdx = authorityAndPath.indexOf('/')
    val authority = if (slashIdx >= 0) authorityAndPath.substring(0, slashIdx) else authorityAndPath
    val path = if (slashIdx >= 0) authorityAndPath.substring(slashIdx) else ""
    require('@' !in authority) { "WebSocket 地址不能包含用户名或密码" }
    val hostname = if (authority.startsWith("[")) {
        authority.substringBefore(']') + "]"
    } else {
        authority.substringBefore(':')
    }.lowercase()
    require(hostname.isNotEmpty()) { "WebSocket 地址缺少主机名" }
    if (query.isNotEmpty()) {
        for (pair in query.split('&')) {
            val name = pair.substringBefore('=')
            require(!secretQueryParamRegex.matches(name)) { "WebSocket 地址不能通过查询参数携带密钥（$name）" }
        }
    }
    require(scheme == "wss" || hostname in loopbackHosts) { "非回环地址必须使用 wss://" }
    val trimmed = text.trimEnd('/')
    return ParsedWsUrl(scheme, authority, hostname, path, trimmed)
}

private fun resamplePcm16To24k(pcm: ByteArray): ByteArray {
    val inputSamples = pcm.size / 2
    if (inputSamples <= 0) return ByteArray(0)
    val outputSamples = (inputSamples.toLong() * OPENAI_REALTIME_INPUT_RATE / 16000L).toInt()
    val out = ByteArray(outputSamples * 2)
    fun readInt16Le(index: Int): Int {
        val lo = pcm[index * 2].toInt() and 0xFF
        val hi = pcm[index * 2 + 1].toInt()
        return (hi shl 8) or lo
    }
    for (i in 0 until outputSamples) {
        val src = (i.toDouble() * 16000.0) / OPENAI_REALTIME_INPUT_RATE.toDouble()
        val low = floor(src).toInt()
        val high = minOf(low + 1, inputSamples - 1)
        val frac = src - low
        val sampleLow = readInt16Le(low)
        val sampleHigh = readInt16Le(high)
        val value = (sampleLow + (sampleHigh - sampleLow) * frac).roundToInt().coerceIn(-32768, 32767)
        out[i * 2] = (value and 0xFF).toByte()
        out[i * 2 + 1] = ((value shr 8) and 0xFF).toByte()
    }
    return out
}

private class TencentCaptionDriver(override val url: String) : LiveCaptionDriver {
    override val authorization: String? = null
    override val readyOnOpen: Boolean = false
    override val initialMessages: List<String> = emptyList()
    override val stopMessage: String = """{"type":"end"}"""
    private var ready = false
    private val finalizedIds = mutableSetOf<String>()

    override fun encodeAudio(pcm: ByteArray): List<LiveCaptionFrame> = listOf(LiveCaptionFrame.Binary(pcm))

    override fun handleClose(code: Int, reason: String): LiveCaptionEvent.Error = describeCloseError(code, reason)

    override fun handleMessage(text: String): LiveCaptionMessageResult {
        val obj = parseJsonObject(text) ?: return LiveCaptionMessageResult(emptyList(), emptyList())
        val codeEl = obj["code"] as? JsonPrimitive
        val codeNum = codeEl?.content?.toDoubleOrNull()?.toInt()
        if (codeEl != null && codeEl.content != "0" && codeNum != 0) {
            val msg = when (codeNum) {
                4002 -> "腾讯云实时识别鉴权失败，请检查 SecretId、SecretKey 与 AppID。"
                4003 -> "腾讯云语音识别服务未开通，请先在腾讯云控制台开通。"
                4004 -> "腾讯云语音识别资源包已耗尽，请检查额度。"
                4005 -> "腾讯云账户已欠费，请充值后再试。"
                4006 -> "腾讯云实时识别并发超限，请稍后重试。"
                4000 -> "腾讯云实时识别音频发送过快，请稍后重试。"
                4001 -> "腾讯云实时识别参数错误：${obj.str("message").ifEmpty { "请检查流式识别引擎配置" }}"
                4007 -> "腾讯云实时识别音频解码失败，请检查音频格式。"
                4010 -> "腾讯云实时识别收到未知消息。"
                else -> errorMessageFromRecord(obj, "腾讯云实时识别返回错误")
            }
            val retryable = codeNum in setOf(4008, 4009, 5000, 5001, 5002)
            return LiveCaptionMessageResult(listOf(classifyCaptionFailure(msg, retryable)), emptyList())
        }
        val events = mutableListOf<LiveCaptionEvent>()
        if (!ready) {
            ready = true
            events.add(LiveCaptionEvent.Ready)
        }
        val result = obj.obj("result")
        val sentenceText = result?.str("voice_text_str").orEmpty()
            .ifEmpty { result?.str("text").orEmpty() }
            .ifEmpty { obj.str("text") }
        if (sentenceText.isEmpty()) return LiveCaptionMessageResult(events, emptyList())
        val indexEl = result?.get("index") as? JsonPrimitive
        val id = indexEl?.content?.takeIf { it.isNotEmpty() }
        if (id != null && id in finalizedIds) return LiveCaptionMessageResult(events, emptyList())
        val sliceType = (result?.get("slice_type") ?: obj["slice_type"]) as? JsonPrimitive
        if (sliceType?.content == "2") {
            if (id != null) finalizedIds.add(id)
            events.add(LiveCaptionEvent.Final(sentenceText, id))
        } else {
            events.add(LiveCaptionEvent.Interim(sentenceText, id))
        }
        return LiveCaptionMessageResult(events, emptyList())
    }
}

private class BailianCaptionDriver(
    override val url: String,
    override val authorization: String?,
    model: String,
    language: String,
    taskId: String
) : LiveCaptionDriver {
    override val readyOnOpen: Boolean = false
    private val finalizedIds = mutableSetOf<String>()
    private val runTask = buildJsonObject {
        putJsonObject("header") {
            put("action", "run-task")
            put("task_id", taskId)
            put("streaming", "duplex")
        }
        putJsonObject("payload") {
            put("task_group", "audio")
            put("task", "asr")
            put("function", "recognition")
            put("model", model.ifEmpty { BAILIAN_ASR_REALTIME_DEFAULT_MODEL })
            putJsonObject("parameters") {
                put("format", "pcm")
                put("sample_rate", 16000)
                if (language != "auto") {
                    putJsonArray("language_hints") {
                        add(JsonPrimitive(if (language == "zh") "zh" else "en"))
                    }
                }
            }
            putJsonObject("input") {}
        }
    }.toString()
    private val finishTask = buildJsonObject {
        putJsonObject("header") {
            put("action", "finish-task")
            put("task_id", taskId)
            put("streaming", "duplex")
        }
        putJsonObject("payload") { putJsonObject("input") {} }
    }.toString()

    override val initialMessages: List<String> = listOf(runTask)
    override val stopMessage: String = finishTask

    override fun encodeAudio(pcm: ByteArray): List<LiveCaptionFrame> = listOf(LiveCaptionFrame.Binary(pcm))
    override fun handleClose(code: Int, reason: String): LiveCaptionEvent.Error = describeCloseError(code, reason)

    override fun handleMessage(text: String): LiveCaptionMessageResult {
        val obj = parseJsonObject(text) ?: return LiveCaptionMessageResult(emptyList(), emptyList())
        val header = obj.obj("header")
        val event = header?.str("event").orEmpty()
        return when (event) {
            "task-started" -> LiveCaptionMessageResult(listOf(LiveCaptionEvent.Ready), emptyList())
            "task-finished" -> LiveCaptionMessageResult(emptyList(), emptyList())
            "task-failed", "task-canceled", "task-cancelled" -> {
                val msg = errorMessageFromRecord(obj, "百炼实时识别会话失败")
                val code = header?.str("error_code").orEmpty()
                val retryable = transientErrorRegex.containsMatchIn("$code $msg")
                LiveCaptionMessageResult(listOf(classifyCaptionFailure(msg, retryable)), emptyList())
            }
            "result-generated" -> {
                val sentence = obj.obj("payload")?.obj("output")?.obj("sentence")
                    ?: return LiveCaptionMessageResult(emptyList(), emptyList())
                val captionText = sentence.str("text")
                if (captionText.isEmpty()) return LiveCaptionMessageResult(emptyList(), emptyList())
                val id = (sentence["sentence_id"] as? JsonPrimitive)?.content?.takeIf { it.isNotEmpty() }
                if (id != null && id in finalizedIds) return LiveCaptionMessageResult(emptyList(), emptyList())
                val ev = if ((sentence["sentence_end"] as? JsonPrimitive)?.booleanOrNull == true) {
                    if (id != null) finalizedIds.add(id)
                    LiveCaptionEvent.Final(captionText, id)
                } else {
                    LiveCaptionEvent.Interim(captionText, id)
                }
                LiveCaptionMessageResult(listOf(ev), emptyList())
            }
            else -> LiveCaptionMessageResult(emptyList(), emptyList())
        }
    }
}

private class OpenAiRealtimeCaptionDriver(
    override val url: String,
    override val authorization: String?,
    model: String,
    language: String,
    private val base64Encode: (ByteArray) -> String
) : LiveCaptionDriver {
    private val resolvedModel = model.ifEmpty { "gpt-4o-transcribe" }
    private val supportsServerVad = !resolvedModel.startsWith("gpt-live-transcribe")
    private val gaUpdate = buildJsonObject {
        put("type", "session.update")
        putJsonObject("session") {
            put("type", "transcription")
            putJsonObject("audio") {
                putJsonObject("input") {
                    putJsonObject("format") {
                        put("type", "audio/pcm")
                        put("rate", OPENAI_REALTIME_INPUT_RATE)
                    }
                    putJsonObject("transcription") {
                        put("model", resolvedModel)
                        if (language != "auto") put("language", language)
                    }
                    if (supportsServerVad) {
                        putJsonObject("turn_detection") { put("type", "server_vad") }
                    }
                }
            }
        }
    }.toString()
    private val betaUpdate = buildJsonObject {
        put("type", "transcription_session.update")
        putJsonObject("session") {
            put("input_audio_format", "pcm16")
            putJsonObject("input_audio_transcription") {
                put("model", resolvedModel)
                if (language != "auto") put("language", language)
            }
            if (supportsServerVad) {
                putJsonObject("turn_detection") { put("type", "server_vad") }
            }
        }
    }.toString()

    override val readyOnOpen: Boolean = false
    override val initialMessages: List<String> = listOf(gaUpdate)
    override val stopMessage: String = """{"type":"input_audio_buffer.clear"}"""

    private var ready = false
    private var fallbackSent = false
    private var draft = ""
    private var currentItemId = ""
    private var bytesSinceCommit = 0
    private val finalizedItemIds = mutableSetOf<String>()

    override fun encodeAudio(pcm: ByteArray): List<LiveCaptionFrame> {
        val resampled = resamplePcm16To24k(pcm)
        val append = buildJsonObject {
            put("type", "input_audio_buffer.append")
            put("audio", base64Encode(resampled))
        }.toString()
        if (supportsServerVad) return listOf(LiveCaptionFrame.Text(append))
        bytesSinceCommit += resampled.size
        if (bytesSinceCommit < OPENAI_COMMIT_INTERVAL_BYTES) return listOf(LiveCaptionFrame.Text(append))
        bytesSinceCommit = 0
        return listOf(
            LiveCaptionFrame.Text(append),
            LiveCaptionFrame.Text("""{"type":"input_audio_buffer.commit"}""")
        )
    }

    override fun handleClose(code: Int, reason: String): LiveCaptionEvent.Error = describeCloseError(code, reason)

    override fun handleMessage(text: String): LiveCaptionMessageResult {
        val obj = parseJsonObject(text) ?: return LiveCaptionMessageResult(emptyList(), emptyList())
        return when (obj.str("type")) {
            "session.updated", "transcription_session.updated" -> {
                ready = true
                LiveCaptionMessageResult(listOf(LiveCaptionEvent.Ready), emptyList())
            }
            "session.created", "transcription_session.created" -> LiveCaptionMessageResult(emptyList(), emptyList())
            "conversation.item.input_audio_transcription.delta" -> {
                val delta = obj.str("delta")
                if (delta.isEmpty()) return LiveCaptionMessageResult(emptyList(), emptyList())
                val itemId = obj.str("item_id")
                if (itemId.isNotEmpty() && itemId in finalizedItemIds) {
                    return LiveCaptionMessageResult(emptyList(), emptyList())
                }
                if (itemId.isNotEmpty() && itemId != currentItemId) {
                    currentItemId = itemId
                    draft = ""
                }
                draft += delta
                LiveCaptionMessageResult(listOf(LiveCaptionEvent.Interim(draft, itemId.ifEmpty { null })), emptyList())
            }
            "conversation.item.input_audio_transcription.completed" -> {
                val itemId = obj.str("item_id")
                if (itemId.isNotEmpty() && itemId in finalizedItemIds) {
                    return LiveCaptionMessageResult(emptyList(), emptyList())
                }
                if (itemId.isNotEmpty()) {
                    finalizedItemIds.add(itemId)
                    if (currentItemId == itemId) currentItemId = ""
                }
                val caption = obj.str("transcript").ifEmpty { draft }
                draft = ""
                val events = if (caption.isNotEmpty()) {
                    listOf(LiveCaptionEvent.Final(caption, itemId.ifEmpty { null }))
                } else emptyList()
                LiveCaptionMessageResult(events, emptyList())
            }
            "conversation.item.input_audio_transcription.failed" -> {
                val itemId = obj.str("item_id")
                if (itemId.isNotEmpty()) finalizedItemIds.add(itemId)
                draft = ""
                val msg = errorMessageFromRecord(obj, "实时转写失败")
                LiveCaptionMessageResult(listOf(classifyCaptionFailure(msg, false)), emptyList())
            }
            "input_audio_buffer.speech_started" -> {
                draft = ""
                currentItemId = ""
                LiveCaptionMessageResult(emptyList(), emptyList())
            }
            "error" -> {
                val msg = errorMessageFromRecord(obj, "实时转写返回错误")
                if (!ready && !fallbackSent && openAiFallbackRegex.containsMatchIn(msg)) {
                    fallbackSent = true
                    return LiveCaptionMessageResult(emptyList(), listOf(betaUpdate))
                }
                LiveCaptionMessageResult(
                    listOf(classifyCaptionFailure(msg, transientErrorRegex.containsMatchIn(msg))),
                    emptyList()
                )
            }
            else -> LiveCaptionMessageResult(emptyList(), emptyList())
        }
    }
}

private class PcmJsonCaptionDriver(
    override val url: String,
    override val authorization: String?,
    model: String,
    language: String
) : LiveCaptionDriver {
    override val readyOnOpen: Boolean = false
    override val initialMessages: List<String> = listOf(
        buildJsonObject {
            put("type", "start")
            put("model", model)
            put("language", language)
            put("format", "pcm_s16le")
            put("sampleRate", 16000)
            put("channels", 1)
        }.toString()
    )
    override val stopMessage: String = """{"type":"stop"}"""
    private val finalizedIds = mutableSetOf<String>()

    override fun encodeAudio(pcm: ByteArray): List<LiveCaptionFrame> = listOf(LiveCaptionFrame.Binary(pcm))
    override fun handleClose(code: Int, reason: String): LiveCaptionEvent.Error = describeCloseError(code, reason)

    private fun readSentenceId(obj: JsonObject): String? {
        for (key in listOf("id", "sentence_id", "sentenceId", "index")) {
            val el = obj[key] as? JsonPrimitive ?: continue
            if (el.isString && el.content.isNotEmpty()) return el.content
            val num = el.doubleOrNull
            if (num != null && num.isFinite()) return el.content
        }
        return null
    }

    override fun handleMessage(text: String): LiveCaptionMessageResult {
        val obj = parseJsonObject(text) ?: return LiveCaptionMessageResult(emptyList(), emptyList())
        return when (obj.str("type")) {
            "ready" -> LiveCaptionMessageResult(listOf(LiveCaptionEvent.Ready), emptyList())
            "interim" -> {
                val caption = obj.str("text")
                if (caption.isEmpty()) return LiveCaptionMessageResult(emptyList(), emptyList())
                val id = readSentenceId(obj)
                if (id != null && id in finalizedIds) return LiveCaptionMessageResult(emptyList(), emptyList())
                LiveCaptionMessageResult(listOf(LiveCaptionEvent.Interim(caption, id)), emptyList())
            }
            "final" -> {
                val caption = obj.str("text")
                if (caption.isEmpty()) return LiveCaptionMessageResult(emptyList(), emptyList())
                val id = readSentenceId(obj)
                if (id != null && id in finalizedIds) return LiveCaptionMessageResult(emptyList(), emptyList())
                if (id != null) finalizedIds.add(id)
                LiveCaptionMessageResult(listOf(LiveCaptionEvent.Final(caption, id)), emptyList())
            }
            "error" -> {
                if ((obj["fatal"] as? JsonPrimitive)?.booleanOrNull == false) {
                    return LiveCaptionMessageResult(emptyList(), emptyList())
                }
                val msg = obj.str("message").ifEmpty { obj.str("error") }.ifEmpty { "流式端点返回错误" }
                val retryable = (obj["retryable"] as? JsonPrimitive)?.booleanOrNull
                    ?: transientErrorRegex.containsMatchIn(msg)
                LiveCaptionMessageResult(listOf(classifyCaptionFailure(msg, retryable)), emptyList())
            }
            else -> LiveCaptionMessageResult(emptyList(), emptyList())
        }
    }
}

private data class TencentCreds(val appId: String, val secretId: String, val secretKey: String)

private fun decodeTencentCreds(raw: String): TencentCreds {
    val obj = parseJsonObject(raw.trim()) ?: return TencentCreds("", "", "")
    return TencentCreds(
        appId = obj.str("appId").trim(),
        secretId = obj.str("secretId").trim(),
        secretKey = obj.str("secretKey").trim()
    )
}

internal fun openLiveCaptionDriver(
    configJson: String?,
    providerId: String,
    mode: String,
    nowMs: Long,
    nonce: String,
    randomToken: String,
    hmacSha1Base64: (secret: String, message: String) -> String,
    base64Encode: (ByteArray) -> String
): Pair<LiveCaptionProviderMeta, LiveCaptionDriver> {
    val root = configJson?.let(::parseJsonObject)
    val asrList = root?.get("asr") as? JsonArray
    val settings = root?.obj("settings")
    val row = asrList?.firstOrNull { element ->
        val obj = element as? JsonObject ?: return@firstOrNull false
        obj.str("id") == providerId && (obj["enabled"] as? JsonPrimitive)?.booleanOrNull == true
    } as? JsonObject

    val type = row?.str("type").orEmpty()
    val supportsStreaming = type == "tencent-asr" || type == "dashscope-paraformer" || type == "custom-streaming"
    require(row != null && supportsStreaming) { "请在实时字幕设置中选择已启用的流式识别平台。" }
    if (mode == "stream") {
        val selectedId = settings?.str("liveCaptionPlatformId").orEmpty()
        val confirmedId = settings?.str("liveCaptionCloudConfirmedProviderId").orEmpty()
        require(selectedId == providerId && confirmedId == providerId) {
            "请在实时字幕设置中确认音频上传和计费提示。"
        }
    }

    val apiKey = row.str("apiKey").trim()
    val rawUrl = row.str("streamingUrl").trim()
    val rawModel = row.str("streamingModel").trim()
    val language = normalizeStreamingLanguage(row.str("streamingLanguage"))
    val protocol = when (type) {
        "tencent-asr" -> "tencent-realtime"
        "dashscope-paraformer" -> "bailian-realtime"
        else -> if (row.str("streamingProtocol") == "pcm-json") "pcm-json" else "openai-realtime"
    }
    val resolvedUrl = when (type) {
        "tencent-asr" -> TENCENT_ASR_REALTIME_URL
        "dashscope-paraformer" -> BAILIAN_ASR_REALTIME_URL
        else -> rawUrl
    }
    val resolvedModel = when (type) {
        "tencent-asr" -> if (rawModel.isEmpty() || rawModel == "auto") TENCENT_ASR_REALTIME_DEFAULT_ENGINE else rawModel
        "dashscope-paraformer" -> rawModel.ifEmpty { BAILIAN_ASR_REALTIME_DEFAULT_MODEL }
        else -> rawModel
    }
    val meta = LiveCaptionProviderMeta(
        presetId = row.str("presetId"),
        baseUrl = resolvedUrl,
        model = resolvedModel
    )

    if (protocol == "tencent-realtime") {
        val creds = decodeTencentCreds(apiKey)
        require(creds.secretId.isNotEmpty() && creds.secretKey.isNotEmpty() && creds.appId.isNotEmpty()) {
            "请在腾讯云语音识别设置中补全 SecretId、SecretKey 和 AppID。"
        }
        val parsed = validateStreamingUrl(resolvedUrl)
        val basePath = parsed.path.trimEnd('/')
        val pathWithAppId = if (basePath.endsWith("/${creds.appId}")) basePath else "$basePath/${creds.appId}"
        val timestamp = nowMs / 1000L
        val expired = timestamp + 300L
        val voiceId = "biliscript-${nowMs.toString(36)}-$randomToken"
        val queryParams = mapOf(
            "engine_model_type" to resolvedModel,
            "expired" to expired.toString(),
            "needvad" to "1",
            "nonce" to nonce,
            "secretid" to creds.secretId,
            "timestamp" to timestamp.toString(),
            "voice_format" to "1",
            "voice_id" to voiceId
        ).entries.sortedBy { it.key }
        val canonicalQuery = queryParams.joinToString("&") { "${it.key}=${it.value}" }
        val signStr = "${parsed.hostPort}$pathWithAppId?$canonicalQuery"
        val signature = hmacSha1Base64(creds.secretKey, signStr)
        val encodedQuery = queryParams.joinToString("&") {
            "${percentEncodeComponent(it.key)}=${percentEncodeComponent(it.value)}"
        }
        val signedUrl = "${parsed.scheme}://${parsed.hostPort}$pathWithAppId?$encodedQuery&signature=${percentEncodeComponent(signature)}"
        return meta to TencentCaptionDriver(signedUrl)
    }

    if (type == "dashscope-paraformer") {
        require(apiKey.isNotEmpty()) { "请在阿里云百炼语音识别设置中填写 API Key。" }
    }
    val validated = validateStreamingUrl(resolvedUrl)
    val authHeader = apiKey.takeIf { it.isNotEmpty() }?.let { "Bearer $it" }
    val driver: LiveCaptionDriver = when (protocol) {
        "bailian-realtime" -> BailianCaptionDriver(
            validated.normalized, authHeader, resolvedModel, language, "${nowMs.toString(36)}-$randomToken"
        )
        "pcm-json" -> PcmJsonCaptionDriver(validated.normalized, authHeader, resolvedModel, language)
        else -> OpenAiRealtimeCaptionDriver(validated.normalized, authHeader, resolvedModel, language, base64Encode)
    }
    return meta to driver
}
