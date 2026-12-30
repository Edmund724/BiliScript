package com.biliscript.reader

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.serialization.json.*

internal class SpeechFailure(val notice: String) : Exception(notice)
internal class SpeechSettingsResult(val view: JsonObject, val saved: JsonObject?)
internal class SpeechConfirmation(val name: String, val endpoint: String, val quota: String, val count: Int)

internal const val MAX_SPEECH_BYTES = 16 * 1024 * 1024

// 每次使用独立的内存 worker。设置页的试填值不会进入持久存储或覆盖对话的模型设置。
internal class SpeechService(
    private val snapshot: SpeechSnapshot,
    edit: JsonObject = buildJsonObject {},
    key: String = ""
) {
    private val replacement = key.trim().takeIf { it.isNotEmpty() }?.let { SpeechKey(it) }
    private val change = buildJsonObject {
        require("apiKey" !in edit)
        edit.forEach { (name, value) -> put(name, value) }
        if (replacement != null) {
            require("provider" in edit)
            put("apiKey", replacement.reference)
        }
    }
    private var route: SpeechRoute? = null
    private var authorize: (() -> Unit)? = null
    private var audio: ByteArray? = null

    fun bind(js: JsRuntimePort, sambert: suspend (SambertSpeech) -> ByteArray) {
        js.asyncFunction("__sambert") { args ->
            val input = (args.single() as String).asObject()
            val task = SambertSpeech(
                request(input.string("url"), "GET", input.getValue("headers").jsonObject),
                input.string("body")
            )
            sambert(task)
        }
        js.function("__speechAudio") { args ->
            check(route != null && audio == null)
            val bytes = args.single() as ByteArray
            require(bytes.size in 1..MAX_SPEECH_BYTES)
            audio = bytes
            Unit
        }
    }

    fun request(url: String, method: String, headers: JsonObject): NativeRequest {
        checkNotNull(authorize).invoke()
        return checkNotNull(route).request(url, method, headers)
    }

    suspend fun settings(reader: CoreReader): SpeechSettingsResult {
        val config = WorkerSettings(snapshot.config, snapshot.settings)
        val view = reader.evaluateWorker(change, """
            return JSON.stringify(await biliscriptCore.speechSettings(input));
        """, config).asObject()
        view["error"]?.let { throw SpeechFailure(it.jsonPrimitive.content) }
        val saved = if (change.isEmpty()) null else snapshot.restore(checkNotNull(config.speech), replacement)
        return SpeechSettingsResult(view, saved)
    }

    suspend fun voices(reader: CoreReader): JsonArray {
        val draft = change["provider"]?.jsonObject ?: throw SpeechFailure("音色列表请求参数无效。")
        val credentials = snapshot.credentials(draft, replacement)
        if (credentials.isEmpty()) throw SpeechFailure("请先填写 MOSS API Key 后再拉取音色。")
        val target = SpeechRoute(draft, credentials)
        val job = currentCoroutineContext().job
        authorize = { job.ensureActive() }
        route = target
        return try {
            val config = WorkerSettings(snapshot.config, snapshot.settings)
            val result = reader.evaluateWorker(change, """
                return JSON.stringify(await biliscriptCore.listSpeechVoices(input));
            """, config).asObject()
            result["error"]?.let { throw SpeechFailure(it.jsonPrimitive.content) }
            result["voices"]?.jsonArray ?: JsonArray(emptyList())
        } finally {
            authorize = null
            route = null
        }
    }

    suspend fun play(
        reader: CoreReader, text: String,
        confirm: suspend (SpeechConfirmation) -> Boolean,
        current: () -> Boolean,
        onAudio: suspend (ByteArray) -> Unit
    ) {
        val view = settings(reader).view
        val draft = change["provider"]?.jsonObject
        val config = WorkerSettings(snapshot.config, snapshot.settings)
        val prepared = reader.evaluateWorker(buildJsonObject { put("text", text) }, """
            return JSON.stringify(await biliscriptCore.prepareSpeech(input.text));
        """, config).asObject()
        val id = prepared.string("id")
        val provider = draft ?: view.getValue("providers").jsonArray
            .singleOrNull { it.jsonObject.string("id") == id }?.jsonObject
            ?: throw SpeechFailure("朗读平台已变更，请重新朗读。")
        val preset = view.getValue("presets").jsonArray
            .single { it.jsonObject.string("kind") == provider.string("kind") }.jsonObject
        val credentials = snapshot.credentials(provider, replacement)
        if (credentials.isEmpty() && provider.string("kind") != "openai") {
            throw SpeechFailure("请在语音合成设置中填写 API Key。")
        }
        val target = SpeechRoute(provider, credentials)
        val chunks = if (draft != null) listOf(text) else prepared.getValue("chunks").jsonArray.map { it.jsonPrimitive.content }
        if (chunks.isEmpty()) throw SpeechFailure("没有可朗读的文字，请重新选择。")
        if (!confirm(SpeechConfirmation(provider.string("name"), target.endpoint, preset.string("quota"), chunks.size))) return
        val job = currentCoroutineContext().job
        fun checkCurrent() {
            job.ensureActive()
            if (!current()) throw SpeechFailure("朗读平台已变更，请重新朗读。")
        }
        for (chunk in chunks) {
            checkCurrent()
            authorize = ::checkCurrent
            route = target
            val bytes = try {
                val error = reader.evaluateWorker(buildJsonObject {
                    put("id", id)
                    put("text", chunk)
                    if (draft != null) put("draft", change)
                }, """
                    return input.draft
                        ? await biliscriptCore.previewSpeechDraft(input.draft, input.text)
                        : await biliscriptCore.synthesizeSpeech(input.id, input.text);
                """, config)
                if (error.isNotEmpty()) throw SpeechFailure(error)
                checkNotNull(audio)
            } finally {
                authorize = null
                route = null
                audio = null
            }
            currentCoroutineContext().ensureActive()
            onAudio(bytes)
        }
    }
}
