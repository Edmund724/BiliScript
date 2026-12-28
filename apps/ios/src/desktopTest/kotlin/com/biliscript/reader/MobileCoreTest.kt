package com.biliscript.reader

import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ThinkingEntry
import com.biliscript.mobile.chat.ThinkingView
import com.biliscript.mobile.core.*
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.settings.SpeechForm
import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeFlashCard
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileCoreTest {
    @Test
    fun officialHttpsUrlValidationRejectsSpoofingAndControlChars() {
        assertTrue(isBiliOfficialHttpsUrl("https://passport.bilibili.com/h5-app/passport/risk?token=abc"))
        assertTrue(isBiliOfficialHttpsUrl("https://bilibili.com/"))
        assertTrue(isBiliOfficialHttpsUrl("https://passport.biligame.com/x/passport-login/web/crossDomain"))
        assertFalse(isBiliOfficialHttpsUrl("""https://evil.com\@bilibili.com"""))
        assertFalse(isBiliOfficialHttpsUrl("https://user:pass@bilibili.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://bilibili.com:8443/"))
        assertFalse(isBiliOfficialHttpsUrl("http://bilibili.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://bilibili.com.evil.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://passport.bilibili.com/\r\nfoo"))
        assertFalse(isBiliOfficialHttpsUrl(null))
        assertFalse(isBiliOfficialHttpsUrl("   "))
    }

    @Test
    fun encodedQueryAndCookieParsingPreservePercentEncoding() {
        val params = parseBiliEncodedQueryParams(
            "https://passport.bilibili.com/x/crossDomain?SESSDATA=abc%2C123&DedeUserID=42#frag"
        )
        assertEquals("abc%2C123", params["SESSDATA"])
        assertEquals("42", params["DedeUserID"])

        val fromHeader = parseBiliCookieHeader("Cookie: SESSDATA=abc%2C123; bili_jct=xyz; DedeUserID=42")
        assertEquals("abc%2C123", fromHeader["SESSDATA"])
        assertEquals("xyz", fromHeader["bili_jct"])

        val fromSetCookie = parseBiliSetCookieHeaders(
            listOf("SESSDATA=abc%2C123; Path=/; HttpOnly", "DedeUserID=42; Domain=.bilibili.com")
        )
        assertEquals("abc%2C123", fromSetCookie["SESSDATA"])
        assertEquals("42", fromSetCookie["DedeUserID"])
    }

    @Test
    fun libraryPolicyClassifiesOfficialEntriesAndRejectsSpoofedHosts() {
        assertEquals("https://www.bilibili.com/watchlater/", BiliLibraryPage.fromKey("watchlater")?.official)
        assertNull(BiliLibraryPage.fromKey("evil"))
        assertTrue(isBiliLibraryDocumentUrl("https://space.bilibili.com/42/favlist"))
        assertTrue(isBiliLibraryDocumentUrl("https://passport.bilibili.com/login"))
        assertEquals(BiliLibraryDestination.VIDEO, classifyBiliLibraryUrl("https://www.bilibili.com/video/BV1mAam6tEL8"))
        assertFalse(isBiliLibraryDocumentUrl("https://www.bilibili.com/video/av42"))
        assertFalse(isBiliLibraryDocumentUrl("https://space.bilibili.com.example.org/"))
        assertTrue(isBiliLoginAllowedUrl("https://passport.biligame.com/login"))
        assertFalse(isBiliLoginAllowedUrl("http://passport.bilibili.com/login"))
    }

    @Test
    fun settingsSearchStrictParserRejectsBadCapabilityAndVersion() {
        val valid = """
            {
              "version": 1,
              "items": [
                {
                  "id": "appearance.theme",
                  "title": "主题模式",
                  "aliases": ["深色"],
                  "path": ["外观"],
                  "platforms": { "ios": { "section": "appearance" } }
                }
              ]
            }
        """.trimIndent()
        val parsed = parseSettingsSearchIndexStrict(valid)
        assertEquals(1, parsed.version)
        assertEquals(1, parsed.items.size)

        val badCapability = valid.replace(""""section": "appearance"""", """"section": "appearance", "capability": "unknown"""")
        assertTrue(runCatching { parseSettingsSearchIndexStrict(badCapability) }.isFailure)

        val badVersion = valid.replace(""""version": 1""", """"version": 2""")
        assertTrue(runCatching { parseSettingsSearchIndexStrict(badVersion) }.isFailure)
    }

    @Test
    fun sambertSessionAssemblesChunksAndGuardsTaskIdAndLimits() {
        val session = SambertSpeechSession("""{"header":{"task_id":"t-1"}}""", maxBytes = 8)
        assertTrue(session.append(byteArrayOf(1, 2, 3)))
        assertTrue(session.append(byteArrayOf(4, 5)))
        assertFalse(session.append(byteArrayOf(6, 7, 8, 9)))
        assertEquals(SambertEvent.InvalidProtocol, session.onMessage("""{"header":{"task_id":"other","event":"task-finished"}}"""))
        assertEquals(SambertEvent.TaskFailed, session.onMessage("""{"header":{"task_id":"t-1","event":"task-failed"}}"""))
        assertEquals(SambertEvent.Continue, session.onMessage("""{"header":{"task_id":"t-1","event":"result-generated"}}"""))
        val finished = session.onMessage("""{"header":{"task_id":"t-1","event":"task-finished"}}""") as SambertEvent.Finished
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), finished.audio)
    }

    @Test
    fun providerRulesAndTencentCredentialCodecRoundTrip() {
        assertNull(validateHttpsBaseUrl("https://api.deepseek.com/v1"))
        assertNotNull(validateHttpsBaseUrl("http://localhost:8080/v1"))
        assertNotNull(validateHttpsBaseUrl("https://api.example.com/v1?token=1"))
        assertNotNull(validateHttpsBaseUrl("https://user:pass@api.example.com/v1"))
        assertTrue(isTencentAsrProvider(null, null, null, "https://asr.cloud.tencent.com/asr/flash/v1"))

        val packed = encodeTencentCredentialsJson(" AKID ", " SEC ", " 12500001 ")
        val decoded = decodeTencentCredentialsJson(packed)
        assertEquals(TencentCredentialFields("AKID", "SEC", "12500001"), decoded)
    }

    @Test
    fun playbackUrlsWidgetsAndUtf8IncompleteTailWorkAcrossEdgeCases() {
        assertEquals(
            "https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=15",
            buildBilibiliPlaybackUrl("https://www.bilibili.com/video/BV1xx411c7mD/", "BV1xx411c7mD", 0L, 2, 15.9)
        )
        assertEquals(
            "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=9",
            appendPlaybackTimestamp("https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm=1#top", 9.4)
        )

        val encodedCards = encodeNativeCardsJson(
            NativeCardsData(title = "T", cards = listOf(NativeFlashCard(id = "c1", front = "Q", back = "A")))
        )
        assertTrue(encodedCards.contains(""""front":"Q""""))
        assertEquals(
            AnkiExportPayload("cards.tsv", "Q\tA"),
            decodeAnkiExportPayload("""{"filename":"cards.tsv","content":"Q\tA"}""")
        )

        val emoji = "😀".encodeToByteArray()
        assertEquals(0, emoji.utf8IncompleteTail())
        assertEquals(3, emoji.copyOf(3).utf8IncompleteTail())
        assertEquals(0, byteArrayOf(0xe0.toByte(), 0x80.toByte()).utf8IncompleteTail())
    }

    @Test
    fun eventCodecDecodesFramesAttachmentsAndLegacyFields() {
        val chatPayload = parseJsonObjectOrNull(
            """
            {
              "requestId": "req-1",
              "conversationId": "conv-1",
              "processStartedAtMs": 1000,
              "processElapsedMs": 250,
              "event": {
                "type": "tool-result",
                "id": "call-1",
                "name": "web_search",
                "args": { "query": "KMP" },
                "status": "done",
                "sources": [
                  { "title": "Docs", "url": "https://www.example.com:8443/docs?q=1", "snippet": "ok", "paid": true }
                ],
                "questions": ["继续吗", "继续吗", "  "]
              }
            }
            """.trimIndent()
        )!!
        val chatFrame = decodeChatFrame(chatPayload)
        assertEquals("req-1", chatFrame.requestId)
        assertEquals("conv-1", chatFrame.conversationId)
        assertEquals(1000L, chatFrame.processStartedAtMs)
        assertEquals(250L, chatFrame.processElapsedMs)
        assertEquals("KMP", chatFrame.toolQuery)
        assertEquals(1, chatFrame.toolSources.size)
        assertEquals("example.com", chatFrame.toolSources.single().displayDomain)
        assertTrue(chatFrame.toolSources.single().paid)

        val tokenFrame = decodeChatFrame(
            parseJsonObjectOrNull("""{"requestId":"r2","conversationId":"c2","event":{"type":"token","data":"  "}}""")!!
        )
        assertEquals("  ", tokenFrame.data)

        val overviewFrame = decodeOverviewFrame(
            parseJsonObjectOrNull(
                """
                {
                  "requestId": "ov-1",
                  "text": "结论",
                  "reset": true,
                  "hasConclusion": true,
                  "chapter": { "title": "开场", "timestampSeconds": 12.5, "to": 30.0, "summary": "简介" }
                }
                """.trimIndent()
            )!!
        )
        assertTrue(overviewFrame.reset)
        assertTrue(overviewFrame.hasConclusion)
        val chapter = overviewFrame.chapter!!
        assertEquals(12.5, chapter.timeSec, 0.001)
        assertEquals(30.0, chapter.toSec!!, 0.001)

        val legacyImage = decodeChatImage(
            parseJsonObjectOrNull("""{"dataUrl":"data:image/png;base64,QUJDRA==","byteLength":4}""")!!
        )!!
        assertEquals("image/png", legacyImage.mime)
        assertEquals("QUJDRA==", legacyImage.rawBase64())
        assertEquals(4L, legacyImage.sizeBytes)

        val legacyText = decodeChatTextAttachment(
            parseJsonObjectOrNull("""{"name":"note.txt","text":"hello","sizeBytes":5}""")!!
        )!!
        assertEquals("hello", legacyText.text)
        assertEquals(5L, legacyText.sizeBytes)
        val encodedTextWithoutAlias = encodeChatTextAttachment(legacyText, includeSizeBytesAlias = false)
        assertFalse("sizeBytes" in encodedTextWithoutAlias)
        val encodedTextWithAlias = encodeChatTextAttachment(legacyText, includeSizeBytesAlias = true)
        assertEquals(5L, encodedTextWithAlias.optLongFlexible("sizeBytes"))

        val quote = ChatQuoteAttachment(text = "摘录", sourceLabel = "AI")
        assertEquals("assistant", encodeChatQuote(quote, defaultAssistantRole = true).optRawString("sourceRole"))
        assertNull(encodeChatQuote(quote, defaultAssistantRole = false).optRawString("sourceRole"))

        val fromToolSingle = decodeChatSearchSourcesFromToolContent("""{"url":"https://docs.github.com/en","title":"GH"}""")
        assertEquals("docs.github.com", fromToolSingle.single().displayDomain)
    }

    @Test
    fun asrPreviewCodecSortsIslandsAndGuardsMonotonicProgress() {
        val guard = AsrPreviewProgressGuard()
        val first = parseJsonObjectOrNull(
            """
            {
              "message": "进度 2",
              "fraction": 0.5,
              "preview": {
                "completedChunkIndices": [0, 2],
                "totalChunks": 4,
                "islands": [
                  { "startSec": 20.0, "startChunkIndex": 2, "items": [{ "from": 21.0, "to": 23.0, "content": "第二段" }] },
                  { "startSec": 0.0, "startChunkIndex": 0, "items": [
                    { "from": 1.0, "to": 3.0, "content": "第一段" },
                    { "from": -1.0, "to": 0.0, "content": "非法负时间" },
                    { "from": 4.0, "to": 5.0, "content": "   " }
                  ] }
                ]
              }
            }
            """.trimIndent()
        )!!
        val accepted = guard.accept(first)!!
        assertEquals(2, accepted.completed)
        assertEquals(4, accepted.total)
        assertEquals(listOf("第一段", "第二段"), accepted.preview!!.flattenedCues.map { it.content })

        val staleNullTotal = parseJsonObjectOrNull(
            """{"message":"晚到","preview":{"completedChunkIndices":[0,2],"totalChunks":null,"islands":[]}}"""
        )!!
        assertNull(guard.accept(staleNullTotal))

        val regressedCount = parseJsonObjectOrNull(
            """{"message":"倒退","preview":{"completedChunkIndices":[0],"totalChunks":4,"islands":[]}}"""
        )!!
        assertNull(guard.accept(regressedCount))
    }

    @Test
    fun speechSettingsCodecMapsAddressesVoicesAndKeyBoundaries() {
        val payload = parseJsonObjectOrNull(
            """
            {
              "activeId": "p-1",
              "voice": "zh-CN",
              "rate": 1.25,
              "volume": 0.8,
              "presets": [
                {
                  "kind": "sambert",
                  "name": "阿里云百炼 Sambert",
                  "baseUrl": "",
                  "model": "sambert",
                  "voice": "sambert-zhichu-v1",
                  "voices": ["sambert-zhichu-v1"],
                  "voiceLabels": { "sambert-zhichu-v1": "知初" },
                  "quota": "免费额度",
                  "keyUrl": "https://bailian.example/key"
                },
                {
                  "kind": "openai",
                  "name": "自定义",
                  "baseUrl": "https://api.openai.com/v1/audio/speech",
                  "model": "tts-1",
                  "voice": "alloy",
                  "voices": ["alloy"],
                  "quota": "按量计费",
                  "keyUrl": ""
                }
              ],
              "providers": [
                { "id": "p-1", "kind": "sambert", "name": "百炼", "baseUrl": "", "model": "sambert", "voice": "sambert-zhichu-v1", "hasKey": true },
                { "id": "p-2", "kind": "openai", "name": "自建", "baseUrl": "https://tts.example.com/v1/speech", "model": "tts-1", "voice": "alloy", "hasKey": false }
              ]
            }
            """.trimIndent()
        )!!
        val snapshot = decodeSpeechSettings(payload, uploadNotice = "确认提示")
        assertEquals("dashscope.aliyuncs.com", snapshot.providers[0].address)
        assertEquals("知初", snapshot.providers[0].voice)
        assertEquals("确认提示", snapshot.providers[0].uploadNotice)
        assertEquals("tts.example.com", snapshot.providers[1].address)

        val openaiOptions = decodeSpeechEditorOptions(snapshot.providerRows[1], snapshot.presetFor(snapshot.providerRows[1]))
        assertTrue(openaiOptions.voices.isEmpty())
        assertNull(openaiOptions.savedBaseUrl)

        val form = SpeechForm("百炼", "https://custom.test", "custom-model", "sambert-zhichu-v1")
        val iosEdit = encodeSpeechProviderDraftEdit("p-1", "sambert", form)
        assertFalse("apiKey" in iosEdit)
        val androidEdit = encodeSpeechProviderDraftEdit("p-1", "sambert", form, apiKey = "sk-test")
        assertEquals("sk-test", androidEdit.optRawString("apiKey"))

        val preview = encodeSpeechPreviewProvider("p-1", "sambert", form, snapshot.presetsByKind.getValue("sambert"))
        assertEquals("sambert", preview.optRawString("model"))
    }

    @Test
    fun qrLoginPollerHandlesWakeSignalsTransientFailuresAndTerminalStates() = runBlocking {
        val wake = Channel<Unit>(Channel.UNLIMITED)
        val steps = ArrayDeque<QrPollStep<String>>(
            listOf(
                QrPollStep.Waiting,
                QrPollStep.Scanned,
                QrPollStep.TransientFailure("网络抖动"),
                QrPollStep.Approved("ok-token")
            )
        )
        repeat(steps.size) { wake.trySend(Unit) }
        val trace = mutableListOf<String>()
        runQrLoginPolling(
            intervalMs = 60_000L,
            wakeSignal = wake,
            pollOnce = { steps.removeFirst() },
            onScanned = { trace += "scanned" },
            onExpired = { trace += "expired" },
            onRiskVerification = { _, _ -> trace += "risk" },
            onApproved = { trace += "approved:$it" },
            onTransientFailure = { trace += "transient:$it" }
        )
        assertEquals(listOf("scanned", "transient:网络抖动", "approved:ok-token"), trace)

        val wakeRisk = Channel<Unit>(Channel.UNLIMITED).apply { trySend(Unit) }
        var riskUrl: String? = null
        runQrLoginPolling<Unit>(
            intervalMs = 60_000L,
            wakeSignal = wakeRisk,
            pollOnce = { QrPollStep.RiskVerification("https://passport.bilibili.com/risk", "需验证") },
            onScanned = {},
            onExpired = {},
            onRiskVerification = { url, _ -> riskUrl = url },
            onApproved = {}
        )
        assertEquals("https://passport.bilibili.com/risk", riskUrl)
    }

    @Test
    fun chatModelSelectionResolvesFallbacksAndEmptyLabels() {
        val translationOnly = ProviderItem(
            id = "bilibili-index-translate", name = "B站翻译", baseUrl = "https://index.example/v1", enabled = true,
            requiresKey = false, hasSavedKey = true, chatAvailable = false, models = listOf("idx")
        )
        val missingKey = ProviderItem(
            id = "deepseek", name = "DeepSeek", baseUrl = "https://api.deepseek.com/v1", enabled = true,
            requiresKey = true, hasSavedKey = false, chatAvailable = false, models = listOf("deepseek-chat")
        )
        val ready = ProviderItem(
            id = "openai", name = "OpenAI", baseUrl = "https://api.openai.com/v1", enabled = true,
            requiresKey = true, hasSavedKey = true, chatAvailable = true, models = listOf("gpt-5", "gpt-5-mini")
        )
        val thinking = ThinkingView("默认", listOf(ThinkingEntry("default", "默认", true, false)), null)

        val missingDefaultPicker = buildChatModelPicker(
            providers = listOf(translationOnly, missingKey, ready),
            preferredId = "deepseek",
            preferredModel = "deepseek-chat",
            thinking = thinking,
            overridesThinking = false,
            allowFallback = true
        )
        assertNull(missingDefaultPicker.active)
        assertNull(missingDefaultPicker.thinking)
        assertEquals("DeepSeek·未配置密钥", missingDefaultPicker.emptyLabel)

        val fallbackPicker = buildChatModelPicker(
            providers = listOf(translationOnly, ready),
            preferredId = "openai",
            preferredModel = "missing-model",
            thinking = thinking,
            overridesThinking = true,
            allowFallback = true
        )
        assertEquals("gpt-5", fallbackPicker.active?.model)
        assertNotNull(fallbackPicker.thinking)

        val strictPicker = buildChatModelPicker(
            providers = listOf(translationOnly, ready),
            preferredId = "openai",
            preferredModel = "missing-model",
            thinking = thinking,
            overridesThinking = true,
            allowFallback = false
        )
        assertNull(strictPicker.active)
        assertNull(strictPicker.thinking)
    }
}
