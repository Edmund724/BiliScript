@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.Job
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
    private var task: Job? = null
    private var audio: ByteArray? = null

    fun bind(js: QuickJs, sambert: suspend (SambertSpeech) -> ByteArray) {
        js.asyncFunction("__sambert") { args ->
            val input = (args.single() as String).asObject()
            val task = SambertSpeech(
                request(input.string("url"), "GET", input.getValue("headers").jsonObject),
                input.string("body")
            )
            sambert(task).asUByteArray()
        }
        js.function("__speechAudio") { args ->
            check(route != null && audio == null)
            val bytes = args.single() as UByteArray
            require(bytes.size in 1..MAX_SPEECH_BYTES)
            audio = bytes.asByteArray()
            Unit
        }
    }

    fun request(url: String, method: String, headers: JsonObject): NativeRequest {
        checkNotNull(task).ensureActive()
        return checkNotNull(route).request(url, method, headers)
    }

    suspend fun settings(reader: CoreReader): SpeechSettingsResult {
        val result = reader.evaluateWorker(buildJsonObject {
            put("speech", snapshot.settings)
            put("config", snapshot.config)
            put("edit", change)
        }, """
            const {storage} = biliscriptCore;
            await storage.set("local", "androidSpeech", input.speech);
            await storage.set("local", "androidConfig", input.config);
            const view = await biliscriptCore.speechSettings(input.edit);
            const saved = await storage.get("local", "androidSpeech");
            return JSON.stringify({view, saved});
        """).asObject()
        val view = result.getValue("view").jsonObject
        view["error"]?.let { throw SpeechFailure(it.jsonPrimitive.content) }
        val saved = if (change.isEmpty()) null else snapshot.restore(result.getValue("saved").jsonObject, replacement)
        return SpeechSettingsResult(view, saved)
    }

    suspend fun play(
        reader: CoreReader, text: String,
        confirm: suspend (SpeechConfirmation) -> Boolean,
        current: () -> Boolean,
        onAudio: suspend (ByteArray) -> Unit
    ) {
        val view = settings(reader).view
        val draft = change["provider"]?.jsonObject
        val prepared = reader.evaluateWorker(buildJsonObject {
            put("text", text)
            put("speech", snapshot.settings)
        }, """
            await biliscriptCore.storage.set("local", "androidSpeech", input.speech);
            return JSON.stringify(await biliscriptCore.prepareSpeech(input.text));
        """).asObject()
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
        for (chunk in chunks) {
            currentCoroutineContext().ensureActive()
            if (!current()) throw SpeechFailure("朗读平台已变更，请重新朗读。")
            task = currentCoroutineContext().job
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
                """)
                if (error.isNotEmpty()) throw SpeechFailure(error)
                checkNotNull(audio)
            } finally {
                task = null
                route = null
                audio = null
            }
            currentCoroutineContext().ensureActive()
            onAudio(bytes)
        }
    }
}
