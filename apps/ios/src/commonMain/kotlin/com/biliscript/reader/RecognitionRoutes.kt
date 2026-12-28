package com.biliscript.reader

import kotlinx.serialization.json.*

private val taskPath = Regex("[a-zA-Z0-9_-]+")
private val oss = Regex("https://[a-zA-Z0-9-]+[.]oss-cn-(?:beijing|wulanchabu)[.]aliyuncs[.]com(?:/.*)?")
private val bcutResult = Regex("""/task/result\?model_id=[0-9]+&task_id=[A-Za-z0-9_.%+-]+""")
private val recognitionHeaders = setOf("content-type", "accept", "cache-control", "x-dashscope-async", "x-dashscope-ossresourceresolve")

private fun JsonObject.withServiceKey(service: ChatModel, url: String): NativeRequest {
    require(service.apiKey.validHeader() && string("Authorization") == "Bearer " + service.credentialRef)
    return NativeRequest(url, forward(recognitionHeaders) + ("Authorization" to "Bearer " + service.apiKey))
}

private val RecognitionSnapshot.recipientType: String
    get() = service?.recognitionType ?: if (deepSeek == null) "bcut-asr" else "deepseek-asr"

// worker 可能在凭据失效时改选其他平台，录音前和上传时都要核对目标服务。
internal fun RecognitionSnapshot.allowsDictation(key: String): Boolean {
    val type = recipientType
    if (service?.enabled == false || (type == "deepseek-asr" && deepSeek == null)) return false
    val parts = Json.parseToJsonElement(key).jsonArray.map { it.jsonPrimitive.content }
    val base = service?.baseUrl ?: if (type == "bcut-asr") BCUT_BASE else DEEPSEEK_BASE
    val origin = "https://" + base.removePrefix("https://").substringBefore('/').lowercase().removeSuffix(":443")
    return parts.size == 4 && parts[0] == type && parts[1] == (service?.providerId ?: type) &&
        parts[2] == origin && (service == null || parts[3] == service.name)
}

internal class RecognitionRoutes(
    private val snapshot: RecognitionSnapshot, dictationKey: String?, hmac: Hmac
) {
    private val model = snapshot.service
    private val type = snapshot.recipientType
    val tencent = if (type == "tencent-asr") TencentRecognition(checkNotNull(model), hmac) else null

    init {
        if (dictationKey == null) require(model?.enabled == true)
        else require(snapshot.allowsDictation(dictationKey))
    }

    fun request(url: String, method: String, headers: JsonObject): NativeRequest {
        require(url.startsWith("https://") && url.validHeader() && '#' !in url && '\\' !in url)
        return when (type) {
            "openai-transcriptions" -> {
                val service = checkNotNull(model)
                require(method == "POST" && url == service.baseUrl + "/audio/transcriptions")
                headers.withServiceKey(service, url)
            }
            "deepseek-asr" -> {
                require(method == "POST" && url == "$DEEPSEEK_BASE/tools/asr")
                headers.withServiceKey(checkNotNull(snapshot.deepSeek), url)
            }
            "tencent-asr" -> checkNotNull(tencent).request(url, method, headers)
            "dashscope-paraformer" -> {
                val service = checkNotNull(model)
                val base = service.baseUrl.removeSuffix("/api/v1") + "/api/v1"
                when {
                    method == "POST" && url == "$base/services/audio/asr/transcription" ||
                    method == "GET" && url == "$base/uploads?action=getPolicy&model=" + service.name ||
                    method == "GET" && url.startsWith("$base/tasks/") && taskPath.matches(url.substringAfterLast('/')) &&
                        url.removePrefix("$base/tasks/") == url.substringAfterLast('/') -> headers.withServiceKey(service, url)
                    (method == "POST" || method == "GET") && oss.matches(url) ->
                        NativeRequest(url, headers.forward(recognitionHeaders))
                    else -> error("语音识别地址与所选平台不符。")
                }
            }
            "bcut-asr" -> {
                val path = url.removePrefix(BCUT_BASE)
                require(when (method) {
                    "POST" -> path == "/resource/create" || path == "/resource/create/complete" || path == "/task"
                    "GET" -> bcutResult.matches(path)
                    "PUT" -> url.startsWith("https://jssz-boss.biliapi.net/rubick/")
                    else -> false
                })
                NativeRequest(url, headers.forward(recognitionHeaders))
            }
            else -> error("当前识别平台不支持批量转写。")
        }
    }
}
