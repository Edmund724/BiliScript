package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.reader.MemoryStorage
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private const val SPEECH_CONFIG = "speech"
private const val UPLOAD_NOTICE = "朗读文字将发送给选中的平台，可能产生费用。"

internal class SpeechNotice(val notice: String) : Exception(notice)

internal class HarmonySpeechService(
    private val store: HarmonyModelStore,
    private val worker: String,
    private val replayUrl: String? = null
) {
    private fun read() = store.readRawSetting(SPEECH_CONFIG)?.let { Json.parseToJsonElement(it).jsonObject }
        ?: buildJsonObject {}

    private fun JsonObject.providers() = this["providers"]?.jsonArray.orEmpty().map { it.jsonObject }

    private fun settings(input: JsonObject): JsonObject {
        val references = buildJsonObject {
            for (provider in input.providers()) {
                val id = provider.getValue("id").jsonPrimitive.content
                val endpoint = provider.getValue("baseUrl").jsonPrimitive.content
                store.speechAsset(id).reference(endpoint)?.let { put(id, it) }
            }
        }
        return JsonObject(input + ("keys" to references))
    }

    private fun storage(input: JsonObject) = MemoryStorage().apply { replaceSettings(null, input) }

    private suspend fun update(
        input: JsonObject,
        edit: JsonObject,
        replacement: String
    ): Pair<SpeechSettingsSnapshot, JsonObject> {
        val data = storage(input)
        val change = buildJsonObject {
            require("apiKey" !in edit)
            edit.forEach { (name, value) -> put(name, value) }
            if (replacement.isNotBlank()) put("apiKey", Uuid.random().toString())
        }
        val view = withIsolatedJsvm(worker, "BiliScript-SpeechSettings", storage = data) {
            Json.parseToJsonElement(it.evaluateWorkerJson(change, "return await biliscriptCore.speechSettings(input);")).jsonObject
        }
        view.optNonBlankString("error")?.let { throw SpeechNotice(it) }
        val decoded = decodeSpeechSettings(view, UPLOAD_NOTICE)
        require(decoded.providerRows.all { it.optRawString("kind") == "openai" })
        return decoded.copy(presets = decoded.presets.filter { it.kind == "openai" }) to checkNotNull(data.speechSettings())
    }

    suspend fun configure(edit: JsonObject = buildJsonObject {}, key: String = ""): SpeechSettingsSnapshot {
        val old = read()
        val (view, updated) = update(settings(old), edit, key)
        if (edit.isEmpty()) return view
        check(old == read())
        val id = edit.optNonBlankString("remove") ?: edit["provider"]?.let {
            it.jsonObject.optNonBlankString("id") ?: view.providers.last().id
        }
        val asset = id?.let(store::speechAsset)
        fun endpointFor(rows: List<JsonObject>) =
            rows.singleOrNull { it.optRawString("id") == id }?.optNonBlankString("baseUrl")
        val previous = endpointFor(old.providers())
        val target = endpointFor(view.providerRows)
        val rollback = asset?.prepareRollback(previous)
        try {
            if (asset != null) {
                when {
                    key.isNotBlank() -> asset.save(checkNotNull(target), key.trim())
                    previous != target -> asset.remove()
                }
            }
            store.writeRawSetting(SPEECH_CONFIG, JsonObject(updated - "keys").toString())
        } catch (failure: Throwable) {
            rollback?.invoke()
            throw failure
        }
        return view
    }

    suspend fun speak(
        text: String,
        draft: JsonObject?,
        key: String,
        confirm: suspend (String) -> Boolean,
        play: suspend (SpeechSegment) -> Unit
    ) {
        val original = read()
        val input = settings(original)
        val (view, updated) = update(input, draft ?: buildJsonObject {}, key)
        val id = when {
            draft == null -> view.activeId
            else -> draft.getValue("provider").jsonObject.optNonBlankString("id") ?: view.providers.last().id
        }
        if (id.isEmpty()) {
            for (part in text.chunked(400)) {
                play(SpeechSegment(view.rate, view.volume, text = part, voice = view.systemVoice))
            }
            return
        }
        val provider = view.providerRows.single { it.optRawString("id") == id }
        val endpoint = checkNotNull(provider.optNonBlankString("baseUrl"))
        require(isAllowedHarmonyEndpoint(endpoint))
        val selected = JsonObject(updated + ("activeId" to JsonPrimitive(id)))
        val ref = selected.getValue("keys").jsonObject.optNonBlankString(id)
        val config = storage(selected)
        val chunks = withIsolatedJsvm(worker, "BiliScript-SpeechText", storage = config) {
            val result = it.evaluateWorkerJson(buildJsonObject { put("text", text) },
                "return (await biliscriptCore.prepareSpeech(input.text)).chunks;")
            Json.parseToJsonElement(result).jsonArray.map { part -> part.jsonPrimitive.content }
        }
        if (chunks.isEmpty()) throw SpeechNotice("没有可朗读的文字，请重新选择。")
        if (!confirm("将分 ${chunks.size} 段把本次朗读文字发送给${provider.optRawString("name")}，可能产生费用。\n$endpoint")) return
        val target = SpeechTarget(endpoint, ref, store.speechAsset(id), key, replayUrl)
        for (chunk in chunks) {
            currentCoroutineContext().ensureActive()
            if (original != read()) throw SpeechNotice("朗读配置已变更，请重新朗读。")
            val audio = SpeechAudio()
            withIsolatedJsvm(worker, "BiliScript-Speech", storage = storage(selected), installExtra = { scope, js ->
                audio.install(js, target, scope)
            }) {
                val error = it.evaluateWorkerJson(buildJsonObject { put("id", id); put("text", chunk) },
                    "return await biliscriptCore.synthesizeSpeech(input.id, input.text);")
                if (error.isNotBlank()) throw SpeechNotice(error)
            }
            play(SpeechSegment(view.rate, view.volume, audio = checkNotNull(audio.bytes), speedApplied = checkNotNull(audio.speedApplied)))
        }
    }
}

private class SpeechTarget(
    private val endpoint: String,
    private val reference: String?,
    private val asset: ServiceAsset,
    private val key: String,
    private val replayUrl: String?
) {
    suspend fun open(scope: CoroutineScope, call: RcpCall, request: JsonObject, body: ByteArray): String {
        require(request.optRawString("url") == endpoint && request.optRawString("method") == "POST")
        require(request.optRawString("redirect") == "error" && request.optRawString("credentials") == "omit")
        val headers = buildMap {
            put("Content-Type", "application/json")
            if (reference != null) {
                val bearer = request.getValue("headers").jsonObject.entries.single { it.key.equals("authorization", true) }
                require(bearer.value.jsonPrimitive.content == "Bearer $reference")
                val secret = key.trim().ifBlank { checkNotNull(asset.resolve(endpoint, reference)) }
                require(secret.none(Char::isISOControl))
                put("Authorization", "Bearer $secret")
            }
        }
        call.start(scope, replayUrl ?: endpoint, "POST", headers, body, 45000u, 15000u)
        val response = call.head.await()
        require(response.status !in 300..399)
        return buildJsonObject {
            put("url", endpoint)
            put("status", response.status)
            putJsonObject("headers") { response.type?.let { put("content-type", it) } }
        }.toString()
    }
}

private class SpeechAudio {
    var bytes: ByteArray? = null
    var speedApplied: Boolean? = null

    fun install(js: JsRuntimePort, target: SpeechTarget, scope: CoroutineScope): AutoCloseable {
        val call = RcpCall()
        js.function("__httpReserve") { "speech" }
        js.asyncFunction("__httpOpen") { target.open(scope, call, Json.parseToJsonElement(it[1] as String).jsonObject, it[2] as ByteArray) }
        js.asyncFunction("__httpRead") { call.read() }
        js.function("__httpCancel") { call.cancel() }
        js.function("__speechAudio") { bytes = it.single() as ByteArray }
        js.function("__speechMeta") {
            speedApplied = Json.parseToJsonElement(it.single() as String).jsonObject.getValue("speedApplied").jsonPrimitive.boolean
        }
        return AutoCloseable { call.cancel() }
    }
}
