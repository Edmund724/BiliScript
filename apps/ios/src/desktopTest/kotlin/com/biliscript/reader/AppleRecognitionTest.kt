@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.biliscript.mobile.chat.DictationNotice
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.io.encoding.Base64

class AppleRecognitionTest {
    private val hmac: Hmac = { sha1, key, message ->
        val algorithm = if (sha1) "HmacSHA1" else "HmacSHA256"
        Mac.getInstance(algorithm).run {
            init(SecretKeySpec(key, algorithm))
            doFinal(message)
        }
    }

    private fun account(type: String, url: String, model: String, key: String, preset: String = type) = ChatModel(
        url, model, key, false, "selected", "转写", preset, type, listOf(model), true, key.isNotEmpty()
    )

    private class Network(val route: RecognitionRoutes, replies: List<String>) : ReaderSource {
        override val link: String? = null
        override val model: ChatModel? = null
        override fun loadSource() = asset("biliscript-core.js")
        val sent = mutableListOf<NativeRequest>()
        val responses = ArrayDeque(replies)
        private val open = mutableMapOf<String, ByteArray?>()
        override val idle get() = open.isEmpty()

        override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
            js.bindRecognitionHmac { route.tencent }
            js.function("__winterSha256") {
                MessageDigest.getInstance("SHA-256").digest((it.single() as UByteArray).asByteArray()).asUByteArray()
            }
            js.function("__httpReserve") { sent.size.toString() }
            js.asyncFunction("__httpOpen") { args ->
                val options = (args[1] as String).asObject()
                val headers = options["headers"]?.jsonObject ?: buildJsonObject {}
                val url = options.string("url")
                check(!options.toString().contains("device-secret") && !url.contains("DeviceId"))
                val request = route.request(url, options.string("method"), headers)
                sent += request
                open[args[0] as String] = responses.removeFirst().encodeToByteArray()
                buildJsonObject {
                    put("status", 200)
                    put("url", url)
                    putJsonObject("headers") {
                        put("content-type", "application/json")
                        put("etag", "one")
                    }
                }.toString()
            }
            js.asyncFunction("__httpRead") { args ->
                val id = args[0] as String
                open[id]?.asUByteArray().also { open[id] = null }
            }
            js.function("__httpCancel") { args -> open.remove(args[0] as String); Unit }
        }
    }

    private suspend fun probe(snapshot: RecognitionSnapshot, vararg replies: String): List<NativeRequest> {
        val network = Network(RecognitionRoutes(snapshot, null, hmac), replies.toList())
        val payload = buildJsonObject { put("recognition", snapshot.workerConfig()) }
        assertFalse(payload.toString().contains("device-secret"))
        assertFalse(payload.toString().contains("DeviceId"))
        assertFalse(payload.toString().contains("987654321"))
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, network, ::installPlatform)
            try {
                val result = reader.evaluateWorker(payload, """
                    $INSTALL_RECOGNITION
                    try {
                        const info = await biliscriptCore.prepareDictation();
                        if (JSON.parse(info.key)[1] !== providerId) throw new Error("听写平台不符");
                        return JSON.stringify(await biliscriptCore.settings.testProvider("asr", recognition.service));
                    } finally { await restoreRecognition(); }
                """).asObject()
                assertTrue(result.toString(), result.getValue("ok").jsonPrimitive.boolean)
                assertTrue(network.idle)
                assertTrue(network.responses.isEmpty())
                return network.sent
            } finally {
                reader.close()
            }
        }
    }

    @Test fun dictationRequiresConsentForTheCurrentRecipientAndReturnsEditableText() = runBlocking {
        val custom = account("openai-transcriptions", "https://speech.test/v1", "whisper-1", "device-secret", "custom")
        val snapshot = RecognitionSnapshot(custom)
        val network = Network(RecognitionRoutes(snapshot, null, hmac), listOf("""{"text":"今天的笔记"}"""))
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, network, ::installPlatform)
            try {
                val commands = DictationCommands(reader, snapshot)
                val target = commands.prepare(null)
                assertFalse(target.confirmed)
                assertTrue(target.notice.contains("speech.test"))
                assertTrue(runCatching { commands.confirm("another") }.exceptionOrNull() is DictationNotice)
                commands.confirm(target.key)
                assertTrue(commands.prepare(target.key).confirmed)
                val pcm = ByteArray(32_000)
                assertTrue(runCatching { commands.transcribe(target.key, null, pcm) }.isFailure)
                assertTrue(runCatching { commands.transcribe("another", "another", pcm) }.isFailure)
                assertTrue(network.sent.isEmpty())
                assertTrue(commands.transcribe(target.key, target.key, pcm).contains("今天的笔记"))
                assertEquals("https://speech.test/v1/audio/transcriptions", network.sent.single().url)
                assertTrue(network.idle)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun losingTheSelectedDeepSeekKeyStopsDictationBeforeReusingEarlierBcutConsent() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val automatic = RecognitionSnapshot(null)
            val commands = DictationCommands(host.reader, automatic)
            val bcut = commands.prepare(null)
            assertFalse(bcut.confirmed)
            assertTrue(bcut.notice.contains("必剪"))
            commands.confirm(bcut.key)
            assertTrue(commands.prepare(bcut.key).confirmed)
            RecognitionRoutes(automatic, bcut.key, hmac)

            val selected = account("deepseek-asr", DEEPSEEK_BASE, "", "")
            val ai = account("openai", DEEPSEEK_BASE, "model", "device-secret", "deepseek")
            val automaticWithAi = RecognitionSnapshot(null, listOf(ai))
            val suggested = DictationCommands(host.reader, automaticWithAi).prepare(bcut.key)
            assertFalse(suggested.confirmed)
            assertTrue(suggested.notice.contains("DeepSeek"))
            RecognitionRoutes(automaticWithAi, suggested.key, hmac)

            val active = RecognitionSnapshot(selected, listOf(ai))
            val deepSeek = DictationCommands(host.reader, active).prepare(bcut.key)
            assertFalse(deepSeek.confirmed)
            assertTrue(deepSeek.notice.contains("DeepSeek"))
            RecognitionRoutes(active, deepSeek.key, hmac)

            val revoked = RecognitionSnapshot(selected)
            assertFalse(active.matches(revoked))
            assertThrows(IllegalArgumentException::class.java) { RecognitionRoutes(revoked, bcut.key, hmac) }
            assertThrows(IllegalArgumentException::class.java) { RecognitionRoutes(revoked, deepSeek.key, hmac) }
            val attempt = runCatching { DictationCommands(host.reader, revoked).prepare(bcut.key) }
            val warning = attempt.exceptionOrNull() as? DictationNotice
            assertTrue(attempt.getOrNull()?.notice, warning?.text?.contains("字幕识别") == true)
        }
    }

    @Test fun customWhisperAndOfficialDeepSeekSendIndependentCredentials() = runBlocking {
        val custom = account("openai-transcriptions", "https://speech.test/v1", "whisper-1", "device-secret", "custom")
        val request = probe(RecognitionSnapshot(custom), """{"text":"转写"}""").single()
        assertEquals("https://speech.test/v1/audio/transcriptions", request.url)
        assertTrue(request.headers["Authorization"] == "Bearer device-secret")
        val ai = account("anthropic", "https://api.deepseek.com/anthropic", "model", "device-secret", "deepseek")
        val asr = account("deepseek-asr", DEEPSEEK_BASE, "", "")
        val official = probe(RecognitionSnapshot(asr, listOf(ai)), """{"text":"转写"}""").single()
        assertEquals("$DEEPSEEK_BASE/tools/asr", official.url)
        assertTrue(official.headers["Authorization"] == "Bearer device-secret")
        val other = account("openai", "https://api.deepseek.com.invalid/v1", "model", "other", "deepseek")
        assertNull(RecognitionSnapshot(asr, listOf(other)).deepSeek)
        assertFalse(RecognitionSnapshot(asr, listOf(ai)).matches(RecognitionSnapshot(asr, listOf(other))))
    }

    @Test fun bailianPolicyAndResultUseOnlyTheApprovedStorageHostsWithoutAuthorization() = runBlocking<Unit> {
        val service = account("dashscope-paraformer", "https://dashscope.aliyuncs.com",
            "paraformer-v2", "device-secret", "bailian-paraformer")
        val snapshot = RecognitionSnapshot(service)
        val calls = probe(snapshot,
            """{"data":{"policy":"fixture","signature":"test","upload_dir":"files/","upload_host":"https://files.oss-cn-beijing.aliyuncs.com","oss_access_key_id":"id"}}""",
            "", """{"output":{"task_id":"task-001","task_status":"PENDING"}}""",
            """{"output":{"task_id":"task-001","task_status":"SUCCEEDED","results":[{"subtask_status":"SUCCEEDED","transcription_url":"https://results.oss-cn-wulanchabu.aliyuncs.com/a.json"}]}}""",
            """{"transcripts":[{"sentences":[{"begin_time":0,"end_time":1000,"text":"转写"}]}]}"""
        )
        assertEquals(listOf(true, false, true, true, false), calls.map { "Authorization" in it.headers })
        val route = RecognitionRoutes(snapshot, null, hmac)
        assertThrows(IllegalStateException::class.java) {
            route.request("https://files.oss-cn-beijing.aliyuncs.com.invalid/a", "GET", buildJsonObject {})
        }
    }

    @Test fun bcutUploadIsAnonymousAndUsesTheEtagBeforePolling() = runBlocking {
        val service = account("bcut-asr", BCUT_BASE, "7", "")
        val calls = probe(RecognitionSnapshot(service),
            """{"code":0,"data":{"resource_id":"audio","in_boss_key":"obj","upload_id":"upload","per_size":60000,"upload_urls":["https://jssz-boss.biliapi.net/rubick/a?part=1"]}}""",
            "", """{"code":0,"data":{"download_url":"https://jssz-boss.bilibili.co/rubick/a"}}""",
            """{"code":0,"data":{"task_id":"test"}}""",
            """{"code":0,"data":{"state":4,"result":"{\"utterances\":[]}"}}"""
        )
        assertEquals(5, calls.size)
        assertTrue(calls.none { "Cookie" in it.headers || "Authorization" in it.headers })
    }

    @Test fun tencentStandardAndFlashUseNativeKeyReferencesAndSeparateTargets() = runBlocking {
        val standard = account("tencent-asr", TENCENT_STANDARD, "16k_zh",
            """{"secretId":"DeviceId","secretKey":"device-secret"}""")
        val tasks = probe(RecognitionSnapshot(standard),
            """{"Response":{"Data":{"TaskId":200}}}""",
            """{"Response":{"Data":{"Status":2,"Result":"","ResultDetail":null}}}"""
        )
        assertEquals(listOf("CreateRecTask", "DescribeTaskStatus"), tasks.map { it.headers["X-TC-Action"] })
        assertTrue(tasks.all { it.headers.getValue("Authorization").startsWith("TC3-HMAC-SHA256 Credential=DeviceId/") })
        val flash = account("tencent-asr", TENCENT_STANDARD, "16k_zh",
            """{"secretId":"DeviceId","secretKey":"device-secret","appId":"987654321"}""")
        val quick = probe(RecognitionSnapshot(flash),
            """{"code":0,"message":"","flash_result":[{"channel_id":0,"text":"转写","sentence_list":[]}]}"""
        ).single()
        assertTrue(quick.url.startsWith("$TENCENT_FLASH/asr/flash/v1/987654321?"))
        assertTrue(quick.url.contains("&secretid=DeviceId&"))
        val source = "POST" + quick.url.removePrefix("https://")
        assertTrue(quick.headers["Authorization"] == Base64.encode(hmac(true, "device-secret".encodeToByteArray(), source.encodeToByteArray())))
    }

    @Test fun paidConsentIsLimitedToTheSelectedSnapshotAndConfigurationIsRestoredOnFailure() = runBlocking {
        val speech = account("openai-transcriptions", "https://api.siliconflow.cn/v1", "XingChenAGI/XingChenASR-V3.2",
            "device-secret", "siliconflow-sensevoice")
        val snapshot = RecognitionSnapshot(speech, language = "en", paidConfirmed = true)
        DesktopSession { yield() }.use { host ->
            val payload = buildJsonObject { put("recognition", snapshot.workerConfig()) }
            val checks = host.reader.evaluateWorker(payload, """
                const original = {settings:{activeAsrProviderId:"prior"}, ai:[{id:"saved"}]};
                await biliscriptCore.storage.set("local","androidConfig", original);
                $INSTALL_RECOGNITION
                try {
                    return JSON.stringify(await biliscriptCore.settings.getSettings());
                } finally { await restoreRecognition(); }
            """).asObject()
            assertEquals("selected", checks.string("activeAsrProviderId"))
            assertTrue(checks.getValue("asrSiliconFlowPaidConfirmed").jsonPrimitive.boolean)
            assertEquals("en", checks.string("asrLanguage"))
            assertTrue(runCatching {
                host.reader.evaluateWorker(payload, """
                    $INSTALL_RECOGNITION
                    try { throw new Error("已取消"); } finally { await restoreRecognition(); }
                """)
            }.isFailure)
            val original = host.reader.evaluateWorker(buildJsonObject {}, """
                return JSON.stringify(await biliscriptCore.storage.get("local", "androidConfig"));
            """).asObject()
            assertEquals("prior", original.getValue("settings").jsonObject.string("activeAsrProviderId"))
            assertEquals("saved", original.getValue("ai").jsonArray.single().jsonObject.string("id"))
            assertFalse(RecognitionSnapshot(speech).paidConfirmed)
        }
    }
}
