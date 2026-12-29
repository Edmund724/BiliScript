package com.biliscript.reader

import com.biliscript.mobile.core.JsRuntimePort
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executors
import kotlin.io.encoding.Base64

class SpeechServiceTest {
    private val endpoint = "https://speech.test/v1/audio/speech"
    private val sound = "RIFF0000WAVE".encodeToByteArray()
    private val empty = buildJsonObject {}

    private inner class Network : ReaderSource {
        override val link: String? = null
        override val model: ChatModel? = null
        override fun loadSource() = asset("biliscript-core.js")
        lateinit var service: SpeechService
        val sent = mutableListOf<NativeRequest>()
        val bodies = mutableListOf<String>()
        var beforeOpen: () -> Unit = {}
        var beforeRead: suspend () -> Unit = {}
        private val open = mutableMapOf<String, ByteArray?>()
        override val idle get() = open.isEmpty()

        override fun bind(js: JsRuntimePort, generationModel: () -> ChatModel) {
            service.bind(js) { task ->
                sent += task.request
                bodies += task.body
                val id = task.body.asObject().getValue("header").jsonObject.string("task_id")
                task.event("""{"header":{"task_id":"$id","event":"task-started"}}""")
                task.append(sound.copyOfRange(0, 4))
                task.append(sound.copyOfRange(4, sound.size))
                checkNotNull(task.event("""{"header":{"task_id":"$id","event":"task-finished"}}"""))
            }
            js.function("__httpReserve") { sent.size.toString() }
            js.asyncFunction("__httpOpen") { args ->
                beforeOpen()
                val options = (args[1] as String).asObject()
                check(!options.toString().contains("device-secret"))
                val url = options.string("url")
                val request = service.request(url, options.string("method"), options.getValue("headers").jsonObject)
                sent += request
                bodies += (args[2] as ByteArray).decodeToString()
                val encoded = Base64.encode(sound)
                open[args[0] as String] = when {
                    url.contains("googleapis") ->
                        """{"steps":[{"type":"model_output","content":[{"type":"audio","data":"$encoded"}]}]}""".encodeToByteArray()
                    url.contains("xiaomimimo") ->
                        """{"choices":[{"message":{"audio":{"data":"$encoded"}}}]}""".encodeToByteArray()
                    else -> sound
                }
                buildJsonObject {
                    put("status", 200)
                    put("url", url)
                    putJsonObject("headers") { put("content-type", "application/octet-stream") }
                }.toString()
            }
            js.asyncFunction("__httpRead") { args ->
                beforeRead()
                val id = args[0] as String
                open[id].also { open[id] = null }
            }
            js.function("__httpCancel") { args -> open.remove(args[0] as String); Unit }
        }
    }

    private suspend fun <T> Network.run(task: SpeechService, block: suspend (CoreReader) -> T): T {
        service = task
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, this, ::installPlatform)
            try {
                return block(reader)
            } finally {
                reader.close()
            }
        }
    }

    private fun provider(url: String = endpoint, id: String = "") = buildJsonObject {
        putJsonObject("provider") {
            put("id", id)
            put("name", "合成测试")
            put("kind", "openai")
            put("baseUrl", url)
            put("model", "tts-1")
            put("voice", "alloy")
        }
    }

    private suspend fun change(
        saved: JsonObject, edit: JsonObject, key: String = ""
    ): SpeechSettingsResult {
        val task = SpeechService(SpeechSnapshot(saved), edit, key)
        return Network().run(task) { reader ->
            val result = task.settings(reader)
            val cleared = reader.evaluateWorker(empty, """
                const { storage } = biliscriptCore;
                return String((await storage.get("local", "androidSpeech")) === undefined &&
                    (await storage.get("local", "androidConfig")) === undefined);
            """)
            assertEquals("true", cleared)
            assertFalse(result.view.toString().contains("device-secret"))
            result
        }
    }

    private suspend fun selected(): JsonObject {
        val added = change(empty, provider(), "device-secret")
        val id = added.view.getValue("providers").jsonArray.single().jsonObject.string("id")
        return checkNotNull(change(checkNotNull(added.saved), buildJsonObject { put("activeId", id) }).saved)
    }

    @Test fun accountChangesKeepOnlyKeysBoundToTheCurrentEndpoint() = runBlocking {
        val saved = selected()
        val id = saved.string("activeId")
        val same = change(saved, provider(id = id))
        assertEquals("device-secret", checkNotNull(same.saved).getValue("keys").jsonObject.string(id))
        val retyped = change(saved, provider("https://Speech.test:443/v1/audio/speech", id))
        assertTrue(checkNotNull(retyped.saved).getValue("keys").jsonObject.isEmpty())
        val moved = change(saved, provider("https://second.test/speech", id))
        assertTrue(checkNotNull(moved.saved).getValue("keys").jsonObject.isEmpty())
        assertFalse(moved.view.getValue("providers").jsonArray.single().jsonObject.getValue("hasKey").jsonPrimitive.boolean)
        val deleted = change(saved, buildJsonObject { put("remove", id) })
        assertEquals("", deleted.view.string("activeId"))
        assertTrue(deleted.view.getValue("providers").jsonArray.isEmpty())
        assertTrue(checkNotNull(deleted.saved).getValue("keys").jsonObject.isEmpty())
    }

    @Test fun confirmedSelectionUsesWorkerChunksAndOnlyNativeCredentials() = runBlocking {
        val source = Network()
        val task = SpeechService(SpeechSnapshot(selected()))
        val approvals = mutableListOf<SpeechConfirmation>()
        val audio = mutableListOf<ByteArray>()
        source.run(task) { reader ->
            task.play(reader, "好".repeat(400) + "。", approvals::add, { true }) { audio += it }
        }
        assertEquals(2, approvals.single().count)
        assertEquals(endpoint, approvals.single().endpoint)
        assertEquals(listOf(endpoint, endpoint), source.sent.map { it.url })
        assertEquals("Bearer device-secret", source.sent.first().headers["Authorization"])
        assertEquals("。", source.bodies.last().asObject().string("input"))
        assertArrayEquals(sound, audio[0])
        assertArrayEquals(sound, audio[1])
    }

    @Test fun declinedAndStaleApprovalsNeverUploadText() = runBlocking {
        val source = Network()
        val task = SpeechService(SpeechSnapshot(selected()))
        source.run(task) { reader ->
            task.play(reader, "取消", { false }, { true }) { error("不应播放") }
            val result = runCatching {
                task.play(reader, "账号已更改", { true }, { false }) { error("不应播放") }
            }
            assertTrue(result.exceptionOrNull() is SpeechFailure)
        }
        assertThrows(IllegalStateException::class.java) { task.request(endpoint, "POST", empty) }
        assertTrue(source.sent.isEmpty())
    }

    @Test fun revokingSpeechAfterConfirmationBlocksThePendingUpload() = runBlocking {
        val selected = SpeechSnapshot(selected())
        var current = selected
        val source = Network()
        source.beforeOpen = { current = SpeechSnapshot(empty) }
        val task = SpeechService(selected)
        source.run(task) { reader ->
            val result = runCatching {
                task.play(reader, "朗读", { true }, { selected.matches(current) }) {}
            }
            assertTrue(source.sent.isEmpty())
            assertTrue(result.isFailure)
            assertFalse(result.exceptionOrNull().toString().contains("device-secret"))
        }
    }

    @Test fun cancellingAnUploadDoesNotStartAudioOrSendTheNextChunk() = runBlocking {
        val source = Network()
        val started = CompletableDeferred<Unit>()
        val response = CompletableDeferred<Unit>()
        source.beforeRead = {
            started.complete(Unit)
            response.await()
        }
        val task = SpeechService(SpeechSnapshot(selected()))
        val audio = mutableListOf<ByteArray>()
        val playback = launch {
            source.run(task) { reader ->
                task.play(reader, "甲".repeat(401), { true }, { true }) { audio += it }
            }
        }
        try {
            withTimeout(10_000L) {
                started.await()
                playback.cancelAndJoin()
            }
        } finally {
            response.complete(Unit)
            playback.cancelAndJoin()
        }
        assertTrue(audio.isEmpty())
        assertEquals(1, source.sent.size)
    }

    @Test fun switchingTheAccountDuringPlaybackSkipsTheNextChunk() = runBlocking {
        val source = Network()
        val selected = SpeechSnapshot(selected())
        val task = SpeechService(selected)
        var current = selected
        source.run(task) { reader ->
            val result = runCatching {
                task.play(reader, "甲".repeat(401), { true }, { selected.matches(current) }) {
                    current = SpeechSnapshot(empty)
                }
            }
            assertTrue(result.exceptionOrNull() is SpeechFailure)
        }
        assertEquals(1, source.sent.size)
    }

    @Test fun previewOfChangedAddressDoesNotUseTheSavedCredential() = runBlocking {
        val saved = selected()
        val url = "https://preview.test/speech"
        val task = SpeechService(SpeechSnapshot(saved), provider(url, saved.string("activeId")))
        val source = Network()
        source.run(task) { reader ->
            task.play(reader, "试听", { it.endpoint == url }, { true }) { assertArrayEquals(sound, it) }
        }
        assertEquals(url, source.sent.single().url)
        assertNull(source.sent.single().headers["Authorization"])
        assertEquals("试听", source.bodies.single().asObject().string("input"))
    }

    private suspend fun preview(
        kind: String, ai: List<ChatModel>, key: String, asr: List<ChatModel> = emptyList()
    ): NativeRequest {
        val presets = change(empty, empty).view.getValue("presets").jsonArray
        val preset = presets.single { it.jsonObject.string("kind") == kind }.jsonObject
        val edit = buildJsonObject {
            putJsonObject("provider") {
                put("id", "")
                listOf("name", "kind", "model", "voice", "baseUrl").forEach { put(it, preset.string(it)) }
            }
        }
        val snapshot = SpeechSnapshot(empty, ai, asr)
        assertFalse(snapshot.config.toString().contains("device-secret"))
        val task = SpeechService(snapshot, edit, key)
        val source = Network()
        source.run(task) { reader ->
            task.play(reader, "试听", { true }, { true }) { assertArrayEquals(sound, it) }
        }
        return source.sent.single()
    }

    private fun account(baseUrl: String, preset: String, protocol: String) = ChatModel(
        baseUrl, "model", "device-secret", false, preset, preset, preset, protocol, listOf("model"), true, true
    )

    @Test fun untrustedOrMismatchedAccountsNeverOfferReferencesToTheWorker() {
        val snapshot = SpeechSnapshot(empty, ai = listOf(
            account("http://generativelanguage.googleapis.com:443", "gemini", "gemini"),
            account("https://user@generativelanguage.googleapis.com:443", "gemini", "gemini"),
            account("https://generativelanguage.googleapis.com:8443", "gemini", "gemini"),
            account("https://dashscope.aliyuncs.com.evil:443/api/v1", "qwen", "openai"),
            account("https://dashscope.aliyuncs.com:443/api/v1", "custom", "openai")
        ))
        assertTrue(snapshot.config.getValue("ai").jsonArray.isEmpty())
    }

    @Test fun geminiUsesTheOfficialAccountWithAnExplicitHttpsPort() = runBlocking {
        val model = account("https://generativelanguage.googleapis.com:443", "gemini", "gemini")
        val request = preview("gemini", listOf(model), "")
        assertEquals("https://generativelanguage.googleapis.com/v1beta/interactions", request.url)
        assertEquals("device-secret", request.headers["x-goog-api-key"])
    }

    @Test fun sambertAcceptsMixedCaseBailianHost() = runBlocking {
        val model = account("https://DashScope.AliyunCS.com/api/v1", "bailian-paraformer", "bailian")
        val request = preview("sambert", emptyList(), "", listOf(model))
        assertEquals("wss://dashscope.aliyuncs.com/api-ws/v1/inference", request.url)
        assertEquals("Bearer device-secret", request.headers["Authorization"])
    }

    @Test fun sambertReusesQwenWithAnExplicitHttpsPort() = runBlocking {
        val model = account("https://dashscope.aliyuncs.com:443/compatible-mode/v1", "qwen", "openai")
        val request = preview("sambert", listOf(model), "")
        assertEquals("Bearer device-secret", request.headers["Authorization"])
    }

    @Test fun customSpeechAllowsWorkerToOmitTheDefaultHttpsPortWithoutChangingThePath() = runBlocking {
        val task = SpeechService(SpeechSnapshot(empty), provider("https://speech.test:443/v1/Audio/Speech"), "device-secret")
        val source = Network()
        source.run(task) { reader ->
            task.play(reader, "试听", { true }, { true }) { assertArrayEquals(sound, it) }
        }
        val request = source.sent.single()
        assertEquals("https://speech.test/v1/Audio/Speech", request.url)
        assertEquals("Bearer device-secret", request.headers["Authorization"])
    }

    @Test fun officialPresetsUseOnlyTheirApprovedHeaderAndEndpoint() = runBlocking {
        val gemini = ChatModel(
            "https://generativelanguage.googleapis.com", "chat", "device-secret", false,
            "gemini", "Google", "gemini", "gemini", listOf("chat"), true, true
        )
        assertEquals("device-secret", preview("gemini", listOf(gemini), "").headers["x-goog-api-key"])
        assertEquals("Bearer device-secret", preview("mimo", emptyList(), "device-secret").headers["Authorization"])
        val azure = preview("azure", emptyList(), "device-secret")
        assertEquals("https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1", azure.url)
        assertEquals("device-secret", azure.headers["Ocp-Apim-Subscription-Key"])
        assertEquals("audio-24khz-48kbitrate-mono-mp3", azure.headers["x-microsoft-outputformat"])
    }

    @Test fun sambertUsesTheApprovedBeijingAccountAndMatchesTaskEvents() = runBlocking {
        val bailian = ChatModel(
            "https://dashscope.aliyuncs.com/api/v1", "asr", "device-secret", false,
            "bailian", "百炼", "bailian-paraformer", "bailian", listOf("asr"), true, true
        )
        val request = preview("sambert", emptyList(), "", listOf(bailian))
        assertEquals("wss://dashscope.aliyuncs.com/api-ws/v1/inference", request.url)
        assertEquals("Bearer device-secret", request.headers["Authorization"])
        val task = SambertSpeech(request, """{"header":{"task_id":"first"}}""")
        task.append(sound)
        assertThrows(IllegalArgumentException::class.java) {
            task.event("""{"header":{"task_id":"second","event":"task-finished"}}""")
        }
        val failure = assertThrows(SpeechFailure::class.java) {
            task.event("""{"header":{"task_id":"first","event":"task-failed"}}""")
        }
        assertTrue(failure.notice.contains("百炼"))
    }

    @Test fun nativeRequestRequiresApprovedUrlAndMatchingReference() {
        val row = provider().getValue("provider").jsonObject
        val key = SpeechKey("device-secret")
        val route = SpeechRoute(row, listOf(key))
        val headers = buildJsonObject {
            put("Authorization", "Bearer " + key.reference)
            put("Cookie", "untrusted")
        }
        assertNull(route.request(endpoint, "POST", headers).headers["Cookie"])
        val mixed = provider("https://Speech.TEST:443/v1/audio/speech").getValue("provider").jsonObject
        val authorized = SpeechRoute(mixed, listOf(key)).request(endpoint, "POST", headers)
        assertEquals(endpoint, authorized.url)
        assertEquals("Bearer device-secret", authorized.headers["Authorization"])
        assertThrows(IllegalArgumentException::class.java) {
            route.request("https://speech.test:8443/v1/audio/speech", "POST", headers)
        }
        assertThrows(IllegalArgumentException::class.java) {
            route.request("https://Speech.TEST:443/v1/Audio/speech", "POST", headers)
        }
        assertThrows(IllegalArgumentException::class.java) {
            route.request("https://user@speech.test:443/v1/audio/speech", "POST", headers)
        }
        assertThrows(IllegalArgumentException::class.java) { route.request("$endpoint?x", "POST", headers) }
        assertThrows(IllegalArgumentException::class.java) { route.request(endpoint, "GET", headers) }
        assertThrows(IllegalArgumentException::class.java) {
            route.request(endpoint.replace("speech.test", "speech.test.evil"), "POST", headers)
        }
        assertThrows(IllegalArgumentException::class.java) {
            route.request(endpoint, "POST", buildJsonObject { put("Authorization", "Bearer another") })
        }
    }
}
