package com.biliscript.harmony

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.serialization.json.*

internal class TranscriptionTarget(val url: String, val headers: Map<String, String>)

private val forwardedHeaders = setOf(
    "content-type", "accept", "cache-control", "x-dashscope-async", "x-dashscope-ossresourceresolve"
)
private val oss = Regex("https://[a-zA-Z0-9-]+[.]oss-cn-(?:beijing|wulanchabu)[.]aliyuncs[.]com(?:/.*)?")
private val task = Regex("[a-zA-Z0-9_-]+")
private val bcutResult = Regex("""/task/result\?model_id=[0-9]+&task_id=[A-Za-z0-9_.%+-]+""")

internal class HarmonyTranscriptionRoutes(
    private val provider: HarmonyAsrProvider,
    store: HarmonyAsrStore,
    deepSeek: HarmonyModelAuthority?
) {
    private val base = provider.baseUrl
    private val asset = deepSeek?.asset ?: store.assetFor(provider.id)
    private val ref = deepSeek?.credentialRef ?: asset.reference(base).orEmpty()
    private val tencent = if (provider.type == "tencent-asr") {
        HarmonyTranscriptionTencent(ref, checkNotNull(asset.resolve(base, ref)))
    } else null

    fun install(js: JsRuntimePort) {
        tencent?.install(js)
    }

    fun workerProvider() = buildJsonObject {
        put("id", provider.id)
        put("name", provider.name)
        put("presetId", provider.presetId)
        put("type", provider.type)
        put("baseUrl", base)
        put("model", provider.model)
        put("enabled", provider.enabled)
        put("requiresKey", provider.requiresKey)
        put("supportsTimestamps", provider.supportsTimestamps)
        put("apiKey", when (provider.type) {
            "bcut-asr", "deepseek-asr" -> ""
            "tencent-asr" -> checkNotNull(tencent).references()
            else -> ref
        })
    }

    fun authorize(url: String, method: String, raw: JsonObject): TranscriptionTarget {
        require(url.startsWith("https://") && url.none { it <= ' ' || it == '#' || it == '\\' })
        val headers = raw.entries.filter { it.key.lowercase() in forwardedHeaders }
            .associate { it.key to it.value.jsonPrimitive.content.also { value -> require(value.none(Char::isISOControl)) } }
        val keyed = when (provider.type) {
            "openai-transcriptions" -> {
                require(method == "POST" && url == "$base/audio/transcriptions")
                true
            }
            "deepseek-asr" -> {
                require(method == "POST" && url == "$HARMONY_DEEPSEEK_ASR_BASE/tools/asr")
                true
            }
            "tencent-asr" -> {
                require(method == "POST" && base == HARMONY_TENCENT_ASR_BASE && asset.reference(base) == ref)
                return checkNotNull(tencent).authorize(url, raw)
            }
            "dashscope-paraformer" -> {
                val root = base.removeSuffix("/api/v1") + "/api/v1"
                when {
                    method == "POST" && url == "$root/services/audio/asr/transcription" -> true
                    method == "GET" && url == "$root/uploads?action=getPolicy&model=" + provider.model -> true
                    method == "GET" && url.startsWith("$root/tasks/") && task.matches(url.removePrefix("$root/tasks/")) -> true
                    (method == "GET" || method == "POST") && oss.matches(url) -> false
                    else -> error("识别地址与所选服务不符。")
                }
            }
            "bcut-asr" -> {
                val path = url.removePrefix(HARMONY_BCUT_ASR_BASE)
                require(when (method) {
                    "GET" -> bcutResult.matches(path)
                    "POST" -> path == "/resource/create" || path == "/resource/create/complete" || path == "/task"
                    "PUT" -> url.startsWith("https://jssz-boss.biliapi.net/rubick/")
                    else -> false
                })
                false
            }
            else -> error("当前服务不支持音轨识别。")
        }
        if (!keyed) return TranscriptionTarget(url, headers)
        val bearer = raw.entries.single { it.key.equals("authorization", ignoreCase = true) }.value.jsonPrimitive.content
        require(ref.isNotEmpty() && bearer == "Bearer $ref")
        val key = checkNotNull(asset.resolve(base, ref))
        require(key.isNotEmpty() && key.none(Char::isISOControl))
        return TranscriptionTarget(url, headers + ("Authorization" to "Bearer $key"))
    }
}
