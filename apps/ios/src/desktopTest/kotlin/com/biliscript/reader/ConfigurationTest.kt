package com.biliscript.reader

import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConfigurationTest {
    private val key = UUID.randomUUID().toString()
    private val chat = ChatModel("https://model.example/v1", "text", key, true)
    private val asr = ChatModel("https://speech.example/v1", "whisper-1", UUID.randomUUID().toString(),
        false, "speech", "转写", "custom", "openai-transcriptions", listOf("whisper-1"), true, true)
    private val empty = SavedModels(emptyList(), -1)
    private val saved = ConfigurationSnapshot(SavedModels(listOf(chat), 0), SavedModels(listOf(asr), 0), empty)
    private val fresh = ConfigurationSnapshot(empty, empty, empty)
    private val style = AppearancePatch("light", null, 120)

    private fun <T> worker(block: suspend CoreReader.() -> T) = runBlocking {
        withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform, block)
    }

    @Test fun exportedBackupContainsOnlyExplicitPreferencesAndRedactedServiceRows() {
        val file = worker { exportBackup(saved, style) }
        val backup = file.text.asObject()
        assertEquals("biliscript", backup.string("app"))
        assertEquals("1", backup.string("schemaVersion"))
        assertEquals("false", backup.string("includesSecrets"))
        assertFalse(file.text.contains(key))
        assertFalse(file.text.contains(asr.apiKey))
        assertFalse(file.text.contains(chat.credentialRef))
        assertFalse(file.text.contains(asr.credentialRef))
        assertEquals(setOf("ai", "asr"), backup.getValue("providers").jsonObject.keys)
        assertEquals(setOf("readerTheme", "readerFontSizeScale", "defaultModel", "defaultAiModel",
            "activeAsrProviderId", "enableCostGuard"), backup.getValue("settings").jsonObject.keys)
        val preview = worker { previewBackup(fresh, file.text) }
        assertEquals("已导入所确认的设置。", preview.successMessage)
        assertEquals(style, preview.appearance)
        assertFalse(preview.update.chat.single().enabled)
        assertFalse(preview.update.transcription.single().enabled)
        assertNull(preview.update.selectedChat)
        assertNull(preview.update.selectedTranscription)
        assertEquals("", preview.update.chat.single().replacementKey)
    }

    @Test fun sameAccountCanKeepItsKeyButProtocolAndEndpointChangesDisableIt() {
        val file = worker { exportBackup(saved, style) }
        val original = worker { previewBackup(saved, file.text) }.update
        assertTrue(original.chat.single().enabled)
        assertTrue(original.transcription.single().enabled)
        assertEquals("ios-model", original.selectedChat)
        assertEquals("speech", original.selectedTranscription)
        val changed = file.text.replace("model.example", "new.example")
            .replace("speech.example", "transcribe.example")
        val disabled = worker { previewBackup(saved, changed) }.update
        assertFalse(disabled.chat.single().enabled)
        assertFalse(disabled.transcription.single().enabled)
        val protocol = file.text.replace("\"openai\"", "\"anthropic\"")
        assertFalse(worker { previewBackup(saved, protocol) }.update.chat.single().enabled)
    }

    @Test fun secretsRequireAnExplicitBackupFlagAndNeverAppearInReview() {
        val file = worker { exportBackup(saved, style) }
        val incoming = UUID.randomUUID().toString()
        val injected = file.text.replaceFirst("\"apiKey\": \"\"", "\"apiKey\": \"$incoming\"")
        assertEquals("", worker { previewBackup(fresh, injected) }.update.chat.single().replacementKey)
        val authorized = injected.replace("\"includesSecrets\": false", "\"includesSecrets\": true")
        val preview = worker { previewBackup(fresh, authorized) }
        assertEquals(incoming, preview.update.chat.single().replacementKey)
        assertFalse(preview.description.contains(incoming))
        assertFalse(preview.description.contains(key))
        val duplicated = authorized.replace("\"name\": \"text\"", "\"name\": \"$incoming\"")
        assertTrue(runCatching { worker { previewBackup(fresh, duplicated) } }.isFailure)
    }

    @Test fun invalidOrMissingFieldsNeverResetLocalChoices() {
        val config = """{"app":"biliscript","schemaVersion":1,
            "settings":{"readerPalette":"editorial","readerTheme":null,"readerFontSizeScale":999,
            "activeAsrProviderId":"missing","defaultModel":"missing","webSearchEnabled":true}}"""
        val preview = worker { previewBackup(saved, config) }
        assertEquals(AppearancePatch(null, "editorial", null), preview.appearance)
        assertTrue(preview.update.chat.isEmpty())
        assertTrue(preview.update.transcription.isEmpty())
        assertNull(preview.update.selectedChat)
        assertNull(preview.update.selectedTranscription)
    }

    @Test fun unsupportedInvalidAndOversizeArchivesDoNotCreateAConfirmation() {
        val config = """{"app":"biliscript","schemaVersion":1,"settings":{"webSearchEnabled":true}}"""
        assertTrue(runCatching { worker { previewBackup(saved, config) } }.isFailure)
        assertTrue(runCatching { worker { previewBackup(saved, "{") } }.isFailure)
        assertTrue(runCatching { worker { previewBackup(saved, "字".repeat(BACKUP_BYTES / 2)) } }.isFailure)
    }

    @Test fun nestedTencentCredentialsAndEphemeralReferencesNeverLeaveTheDevice() {
        val id = UUID.randomUUID().toString()
        val token = buildJsonObject {
            put("secretId", id)
            put("secretKey", key)
            put("appId", "123456789")
        }.toString()
        val provider = ChatModel(TENCENT_STANDARD, "16k_zh", token, false, "tencent", "转写",
            "tencent-asr", "tencent-asr", listOf("16k_zh"), true, true)
        val settings = ConfigurationSnapshot(empty, SavedModels(listOf(provider), 0), empty)
        val text = worker { exportBackup(settings, style) }.text
        assertFalse(text.contains(id))
        assertFalse(text.contains(key))
        assertFalse(text.contains(provider.credentialRef))
        assertFalse(text.contains("123456789"))
        assertFalse(text.contains("1000000000"))
        val existing = worker { previewBackup(settings, text) }.update.transcription.single()
        assertTrue(existing.enabled)
        assertEquals("", existing.replacementKey)
        assertFalse(worker { previewBackup(fresh, text) }.update.transcription.single().enabled)
    }

    @Test fun redactionAlsoRejectsSecretsCopiedIntoAnotherServicesName() {
        val bad = ChatModel("https://model.example/v1", asr.apiKey, key, true)
        val settings = ConfigurationSnapshot(SavedModels(listOf(bad), 0), saved.transcription, empty)
        assertTrue(runCatching { worker { exportBackup(settings, style) } }.isFailure)
    }

    @Test fun importedSearchCannotEnableNetworkPaidAccessOrUnreviewedEndpoints() {
        val row = ChatModel("https://api.exa.ai", "", key, false, "search-exa", "Exa",
            "exa", "exa", emptyList(), true, true)
        val settings = ConfigurationSnapshot(empty, empty, SavedModels(listOf(row), 0))
        val text = worker { exportBackup(settings, style) }.text
        assertFalse(text.contains(key))
        assertFalse(text.contains("allowPaidSearchProviders"))
        assertFalse(text.contains("webSearchEnabled"))
        assertFalse(text.contains("activeSearchProviderId"))
        val authorized = text.replace("\"includesSecrets\": false", "\"includesSecrets\": true")
            .replace("\"apiKey\": \"\"", "\"apiKey\": \"$key\"")
        val incoming = worker { previewBackup(fresh, authorized) }.update.search.single()
        assertFalse(incoming.enabled)
        assertEquals(key, incoming.replacementKey)
        assertTrue(worker { previewBackup(settings, text) }.update.search.single().enabled)
        assertFalse(worker { previewBackup(settings, authorized.replace("api.exa.ai", "other.example")) }
            .update.search.single().enabled)
        assertFalse(worker { previewBackup(settings, authorized.replace(key, UUID.randomUUID().toString())) }
            .update.search.single().enabled)
    }

    @Test fun mixedSearchBackupReviewsOnlyAcceptedChangesAndNeverGrantsSearchPermission() {
        val existing = ChatModel("https://api.exa.ai", "", key, false, "old-account", "Exa",
            "exa", "exa", emptyList(), true, true)
        val local = ConfigurationSnapshot(saved.chat, saved.transcription, SavedModels(listOf(existing), 0),
            """{"autoGenerateOverview":false}""")
        val skippedSecret = UUID.randomUUID().toString()
        val archive = """
            {"app":"biliscript","schemaVersion":1,"includesSecrets":true,"skippedSearchProviders":999,
             "settings":{"readerPalette":"editorial","autoGenerateOverview":true,"enableCostGuard":false,
                         "activeSearchProviderId":"private-paid","webSearchEnabled":true,"allowPaidSearchProviders":true},
             "providers":{"search":[
                {"id":"private-you","type":"you","baseUrl":"https://api.you.com"},
                {"id":"private-context","type":"contextdev","baseUrl":"https://api.context.dev"},
                {"id":"private-keen","type":"keenable","baseUrl":"https://api.keenable.ai"},
                {"id":"private-instance","type":"searxng","baseUrl":"https://instance.test"},
                {"id":"private-paid","type":"volcengine","baseUrl":"https://open.feedcoopapi.com","apiKey":"$skippedSecret"},
                {"id":"private-tool","type":"mcp","presetId":"mcp","baseUrl":"","mcpServerName":"private-server","mcpToolName":"lookup"},
                {"id":"old-account","name":"private-label","type":"exa","presetId":"exa","baseUrl":"https://api.exa.ai"},
                {"id":"local-web","name":"private-new","type":"firecrawl","presetId":"custom","baseUrl":"https://shared.test"}
             ]}}
        """.trimIndent()
        val preview = worker { previewBackup(local, archive) }
        val search = preview.update.search
        assertEquals(
            listOf("private-keen" to -1, "old-account" to 0, "local-web" to -1),
            search.map { it.providerId to it.position }
        )
        assertEquals(listOf(existing.providerId), search.filter { it.enabled }.map { it.providerId })
        assertTrue(search.all { it.replacementKey.isEmpty() })
        assertTrue(preview.update.enableCostGuard)
        assertNull(preview.update.selectedChat)
        assertNull(preview.update.selectedTranscription)
        assertEquals("""{"readerPalette":"editorial"}""".asObject(), preview.writes())
        assertTrue(preview.description.contains("联网搜索平台 3 个，不导入联网或付费授权。"))
        assertTrue(preview.description.contains("本机不支持 5 个搜索服务，将跳过这些服务。"))
        assertEquals("已跳过本机不支持的 5 个搜索服务，其余兼容配置已导入。", preview.successMessage)
        assertFalse(preview.description.contains("写入本机钥匙串"))
        assertFalse(preview.description.contains("private-"))
        assertFalse(preview.description.contains("old-account"))
        assertFalse(preview.description.contains("https://"))
        assertFalse(preview.description.contains(skippedSecret))
        assertFalse(preview.description.contains(key))
    }

    @Test fun unsupportedSearchAloneCannotConfirmAnEmptyWriteAndInvalidEndpointsAbortThePreview() {
        val onlySearch = """{"app":"biliscript","schemaVersion":1,
            "providers":{"search":[{"id":"private","type":"you","baseUrl":"https://api.you.com"}]}}"""
        val error = runCatching { worker { previewBackup(saved, onlySearch) } }.exceptionOrNull()
        assertTrue(error is UnsupportedServicesOnlyBackup)
        assertEquals("本机不支持备份中的 1 个搜索服务，没有可导入的配置。", error?.message)
        val withChanges = onlySearch.replace("\"providers\":", "\"settings\":{\"readerTheme\":\"dark\"},\"providers\":")
        val invalid = withChanges.replace("api.you.com", "private@bad.test")
        assertTrue(runCatching { worker { previewBackup(saved, invalid) } }.isFailure)
        val unknown = withChanges.replace("\"you\"", "\"unknown\"")
        assertTrue(runCatching { worker { previewBackup(saved, unknown) } }.isFailure)
    }

    @Test fun protectedChoicesAndSkippedSearchServicesDoNotCreateAnEmptyConfirmation() {
        val local = ConfigurationSnapshot(saved.chat, empty, empty, """{"autoGenerateOverview":false}""")
        val text = """
            {"app":"biliscript","schemaVersion":1,"settings":{"autoGenerateOverview":true,"enableCostGuard":false},
             "providers":{"search":[{"id":"instance","type":"searxng","baseUrl":"https://instance.test"}]}}
        """.trimIndent()
        val result = runCatching { worker { previewBackup(local, text) } }
        assertTrue(result.exceptionOrNull() is UnsupportedServicesOnlyBackup)
    }

    @Test fun androidStreamingServiceIsSkippedWhileTheSelectedBatchServiceIsRetained() {
        val text = worker {
            evaluateWorker(buildJsonObject {}, """
                const {settings} = biliscriptCore;
                await settings.saveProviders("asr", [
                    {id:"speech", name:"转写", presetId:"custom", type:"openai-transcriptions",
                     model:"whisper-1", baseUrl:"https://speech.example/v1"},
                    {id:"private-live", name:"私有直播", presetId:"custom-streaming", baseUrl:"",
                     streamingProtocol:"pcm-json", streamingLanguage:"zh", streamingUrl:"wss://audio.test/live"}
                ]);
                await settings.saveSettings({activeAsrProviderId:"speech", liveCaptionPlatformId:"private-live"});
                return await settings.exportSettings();
            """, WorkerSettings("""{"settings":{"searchPresetsAutoActivated":true}}""".asObject()))
        }
        assertTrue(text.contains("custom-streaming"))
        val preview = worker { previewBackup(saved, text) }
        assertEquals("speech", preview.update.selectedTranscription)
        val row = preview.update.transcription.single()
        assertTrue(row.enabled && row.replacementKey.isEmpty())
        assertEquals("speech", row.providerId)
        assertTrue(preview.description.contains("语音转写平台 1 个"))
        assertTrue(preview.description.contains("本机不支持 1 个语音识别服务，将跳过这些服务。"))
        assertEquals("已跳过本机不支持的 1 个语音识别服务，其余兼容配置已导入。", preview.successMessage)
        assertFalse(preview.description.contains("private-live"))
        assertFalse(preview.description.contains("audio.test"))
        assertFalse("liveCaptionPlatformId" in preview.writes())
    }

    @Test fun unsupportedVoiceAndSearchRowsAreCountedTogetherWithoutExposingCredentials() {
        val text = """
            {"app":"biliscript","schemaVersion":1,"includesSecrets":true,"skippedAsrProviders":999,
             "settings":{"readerTheme":"light","activeAsrProviderId":"private","allowPaidSearchProviders":true},
             "providers":{"search":[{"id":"private-web","type":"you","baseUrl":"https://api.you.com"}],
             "asr":[{"id":"private","presetId":"custom-streaming","type":"custom-streaming","baseUrl":"",
                     "streamingProtocol":"pcm-json","streamingUrl":"wss://voice.test/live","apiKey":"$key"},
                    {"id":"cloud","presetId":"tencent-asr","type":"tencent-asr","baseUrl":"https://other.test"}]}}
        """.trimIndent()
        val preview = worker { previewBackup(saved, text) }
        assertTrue(preview.update.transcription.isEmpty())
        assertTrue(preview.update.search.isEmpty())
        assertNull(preview.update.selectedTranscription)
        assertEquals("""{"readerTheme":"light"}""".asObject(), preview.writes())
        assertTrue(preview.description.contains("本机不支持 2 个语音识别服务、1 个搜索服务，将跳过这些服务。"))
        assertEquals("已跳过本机不支持的 2 个语音识别服务、1 个搜索服务，其余兼容配置已导入。", preview.successMessage)
        assertFalse(preview.description.contains("private"))
        assertFalse(preview.description.contains("写入本机钥匙串"))
        assertFalse(preview.description.contains(key))
        val invalid = text.replace("wss://voice.test", "ws://localhost")
        assertTrue(runCatching { worker { previewBackup(saved, invalid) } }.isFailure)
    }

    @Test fun anUnsupportedStreamingServiceAloneCannotBeConfirmed() {
        val text = """
            {"app":"biliscript","schemaVersion":1,"providers":{"asr":[
                {"id":"live","presetId":"custom-streaming","type":"custom-streaming","baseUrl":"",
                 "streamingProtocol":"pcm-json","streamingUrl":"wss://voice.test/live"}]}}
        """.trimIndent()
        val error = runCatching { worker { previewBackup(saved, text) } }.exceptionOrNull()
        assertTrue(error is UnsupportedServicesOnlyBackup)
        assertEquals("本机不支持备份中的 1 个语音识别服务，没有可导入的配置。", error?.message)
    }

    @Test fun automaticAnonymousPresetsDoNotBecomeAnExplicitBackup() {
        val defaults = worker { searchDefaults() }.map {
            ChatModel(it.endpoint, "", "", false, it.providerId, it.providerName, it.presetId, it.wireProtocol,
                emptyList(), it.enabled, it.requiresKey)
        }
        val local = ConfigurationSnapshot(empty, empty, SavedModels(defaults, -1))
        val backup = worker { exportBackup(local, style) }.text.asObject()
        assertFalse("search" in backup.getValue("providers").jsonObject)
        assertTrue(runCatching { worker { exportBackup(local, AppearancePatch(null, null, null)) } }.isFailure)
    }

    @Test fun translationKeyNeverOverridesAnExplicitAiAccountWithTheSameIdentifier() {
        val translation = UUID.randomUUID().toString()
        val text = """{"app":"biliscript","schemaVersion":1,"includesSecrets":true,
            "settings":{"readerPalette":"flyme","subtitleTranslateProviderId":"siliconflow-translate"},
            "providers":{"subtitleTranslateSiliconFlowKey":"$translation","ai":[
                {"id":"siliconflow-translate","name":"模型","baseUrl":"https://api.siliconflow.cn/v1",
                 "models":["chat"],"protocol":"openai","enabled":true,"apiKey":"$key"}
            ]}}"""
        val preview = worker { previewBackup(fresh, text) }
        assertTrue(preview.update.chat.none { it.replacementKey == translation })
        assertTrue(preview.update.chat.isEmpty())
        assertEquals("flyme", preview.appearance.palette)
    }

    @Test fun eligibilityChecksPreserveDisabledAccountsWithoutChangingTheChosenAsrService() {
        val text = worker { exportBackup(saved, style) }.text.replace("\"enabled\": true", "\"enabled\": false")
        val preview = worker { previewBackup(saved, text) }
        assertFalse(preview.update.chat.single().enabled)
        assertFalse(preview.update.transcription.single().enabled)
        assertNull(preview.update.selectedChat)
        assertNull(preview.update.selectedTranscription)
    }

    @Test fun androidBackupCannotLowerAnExistingCostGuard() {
        val original = worker { exportBackup(saved, style) }.text
        val disabled = original.replace("\"enableCostGuard\": true", "\"enableCostGuard\": false")
        val preview = worker { previewBackup(saved, disabled) }
        assertTrue(preview.update.enableCostGuard)
        assertTrue(preview.update.chat.single().enableCostGuard)
        assertTrue(preview.description.contains("费用保护"))
    }

    @Test fun guardDoesNotDependOnASelectedAccountOrAnyImportedRows() {
        val device = ConfigurationSnapshot(SavedModels(listOf(chat), -1), empty, empty)
        val data = worker { exportBackup(device, style) }.text.asObject().getValue("settings").jsonObject
        assertEquals("true", data.string("enableCostGuard"))
        assertFalse("defaultModel" in data)
        val preview = worker { previewBackup(fresh, backup("""{"enableCostGuard":true}""")) }
        assertTrue(preview.update.enableCostGuard)
        assertTrue(preview.description.contains("费用保护"))
        assertTrue(preview.update.chat.isEmpty())
        val guarded = SavedModels(emptyList(), -1, emptyList(), null, null, false, enableCostGuard = true)
        val deviceWithoutModels = ConfigurationSnapshot(guarded, empty, empty)
        val exported = worker { exportBackup(deviceWithoutModels, AppearancePatch(null, null, null)) }
        assertEquals(setOf("enableCostGuard"), exported.text.asObject().getValue("settings").jsonObject.keys)
        assertTrue(worker { previewBackup(fresh, exported.text) }.update.enableCostGuard)
        assertTrue(worker { previewBackup(deviceWithoutModels, backup("""{"readerTheme":"light"}""")) }.update.enableCostGuard)
    }

    @Test fun selectedThinkingLevelSurvivesAnAppleExport() {
        val configured = SavedModels(listOf(chat), 0, emptyList(), null, "high")
        val source = ConfigurationSnapshot(configured, empty, empty)
        val fields = worker { exportBackup(source, style) }.text.asObject().getValue("settings").jsonObject
        assertEquals("high", fields.string("chatThinkingLevel"))
    }

    private fun backup(fields: String) =
        """{"app":"biliscript","schemaVersion":1,"includesSecrets":false,"settings":$fields}"""

    private fun BackupPreview.writes() = checkNotNull(update.preferences).asObject()

    @Test fun supportedSettingsRoundTripThroughTheAndroidWorkerWithoutLocalAuthorityOrSecrets() {
        val subtitles = SubtitlePreferences(targetLanguage = "ja", includeDateInFilename = false,
            includeTimestampInBody = false).select(chat.providerId, chat.name, saved.chat)
            .withDownloadFormat("txt-bilingual")
        val local = buildJsonObject {
            put("readerTheme", "dark")
            put("readerPalette", "editorial")
            put("readerFontSizeScale", 130)
            put(ASR_LANGUAGE, "zh")
            put(SUBTITLE_SETTINGS, subtitleJson.encodeToString(subtitles))
            put("autoGenerateOverview", false)
            put("overviewSummaryMode", "deep")
            put("autoGenerateQuestions", false)
            put("summaryIncludeComments", true)
            put("summaryIncludeDanmaku", true)
            put("chatFollowUpMode", "steer")
            put("chatSendOnEnter", false)
        }
        val device = buildJsonObject {
            local.forEach { (key, value) -> put(key, value) }
            put("readerVoice", "private-voice")
            put("readerTaskAlerts", "private-clip")
            put("allowPaidSearchProviders", true)
            put("webSearchEnabled", true)
            put("asrSiliconFlowPaidConfirmed", true)
        }
        val configured = SavedModels(listOf(chat), 0, emptyList(), null, "low")
        val source = ConfigurationSnapshot(configured, saved.transcription, empty, device.toString())
        val text = worker { exportBackup(source) }.text
        val settings = text.asObject().getValue("settings").jsonObject
        assertEquals(22, settings.size)
        assertEquals("txt-bilingual", settings.string("downloadFormat"))
        assertFalse(text.contains("private-"))
        assertFalse(text.contains(chat.translationProfile.binding))
        assertFalse(text.contains(chat.apiKey))
        assertFalse(text.contains(chat.credentialRef))
        assertFalse(text.contains(asr.apiKey))
        val android = worker {
            evaluateWorker(buildJsonObject { put("text", text) }, """
                const {settings} = biliscriptCore;
                await settings.importSettings(input.text);
                const resolved = await settings.getSettings();
                return JSON.stringify({file: await settings.exportSettings(), mobile: resolved.defaultSubtitleExportFormat});
            """).asObject()
        }
        assertEquals("txt", android.string("mobile"))
        val preview = worker { previewBackup(saved, android.string("file")) }
        assertEquals(local, preview.writes())
        assertEquals("low", preview.update.thinkingLevel)
        assertTrue(preview.update.updateThinking)
        assertTrue(preview.description.contains("评论和弹幕发送给所选模型"))
        assertEquals(BackupPreferences.keys.toSet(), preview.writes().keys)
        val restored = subtitleJson.decodeFromString<SubtitlePreferences>(preview.writes().string(SUBTITLE_SETTINGS))
        assertEquals("txt", restored.exportFormat)
        assertEquals("txt-bilingual", restored.copy(targetLanguage = "zh").downloadFormat)
        assertEquals("txt", restored.withDownloadFormat("txt").downloadFormat)
    }

    @Test fun disabledAutomaticAndCommunityFeaturesStayOffWhenImportingEnabledDefaults() {
        val previous = """{"autoGenerateOverview":false,"summaryIncludeComments":false,"summaryIncludeDanmaku":false}"""
        val local = ConfigurationSnapshot(empty, empty, empty, previous)
        val enabled = backup("""{"autoGenerateOverview":true,"summaryIncludeComments":true,
            "summaryIncludeDanmaku":true,"chatFollowUpMode":"queue","chatSendOnEnter":true}""")
        val preserved = worker { previewBackup(local, enabled) }
        assertEquals(setOf("chatFollowUpMode", "chatSendOnEnter"), preserved.writes().keys)
        assertTrue(preserved.description.contains("保留本机关闭的自动总结、评论、弹幕"))
        val allowed = worker { previewBackup(fresh, enabled) }
        assertTrue(allowed.description.contains("自动总结，可能产生费用"))
        assertTrue(allowed.description.contains("评论和弹幕发送给所选模型"))
        assertEquals(JsonPrimitive(true), allowed.writes()["autoGenerateOverview"])
        val explicitOff = worker { previewBackup(fresh, backup(previous)) }
        assertEquals(previous.asObject(), explicitOff.writes())
    }

    @Test fun explicitAutomaticThinkingIsDifferentFromMissingOrInvalidValues() {
        val automatic = worker {
            val encoded = evaluateWorker(buildJsonObject {}, """
                const {settings} = biliscriptCore;
                await settings.saveSettings({chatThinkingLevel:"high"});
                await settings.saveSettings({chatThinkingLevel:null});
                return await settings.exportSettings();
            """)
            assertEquals(JsonNull, encoded.asObject().getValue("settings").jsonObject["chatThinkingLevel"])
            previewBackup(saved, encoded)
        }
        assertTrue(automatic.update.updateThinking)
        assertNull(automatic.update.thinkingLevel)
        assertTrue(automatic.description.contains("思考强度恢复自动"))
        val incomplete = worker { previewBackup(saved, backup("""{"chatThinkingLevel":"invalid","asrLanguage":"invalid",
            "autoGenerateOverview":"true","overviewSummaryMode":10,"chatSendOnEnter":null,"chatFollowUpMode":"queue"}""")) }
        assertFalse(incomplete.update.updateThinking)
        assertEquals(setOf("chatFollowUpMode"), incomplete.writes().keys)
        val absent = worker { previewBackup(saved, backup("""{"readerPalette":"flyme"}""")) }
        assertFalse(absent.update.updateThinking)
        assertEquals(setOf("readerPalette"), absent.writes().keys)
    }

    @Test fun changingEndpointsDoesNotRebindTheTranslationAccount() {
        val original = SubtitlePreferences().select(chat.providerId, chat.name, saved.chat)
        val local = ConfigurationSnapshot(saved.chat, empty, empty,
            buildJsonObject { put(SUBTITLE_SETTINGS, subtitleJson.encodeToString(original)) }.toString())
        val text = worker { exportBackup(local) }.text
        val updated = text.replace("model.example", "other.example")
        val preview = worker { previewBackup(local, updated) }
        val preserved = subtitleJson.decodeFromString<SubtitlePreferences>(preview.writes().string(SUBTITLE_SETTINGS))
        val other = ChatModel("https://other.example/v1", chat.name, key)
        assertNull(preserved.translator(SavedModels(listOf(other), 0)))
        assertTrue(preview.description.contains("翻译平台未匹配本机授权"))
        assertFalse(preview.update.chat.single().enabled)
        val replacement = UUID.randomUUID().toString()
        val alternate = updated.replace("\"includesSecrets\": false", "\"includesSecrets\": true")
            .replace("\"apiKey\": \"\"", "\"apiKey\": \"$replacement\"")
        val confirmed = worker { previewBackup(local, alternate) }
        assertTrue(confirmed.update.chat.single().enabled)
        assertFalse(confirmed.description.contains(replacement))
        assertEquals(preview.writes(), confirmed.writes())
    }

    @Test fun automaticRecognitionDoesNotBecomeAnExplicitProviderAndLegacyExportFormatStillWorks() {
        val services = SavedModels(listOf(asr), -1, emptyList(), null, null, true)
        val automatic = ConfigurationSnapshot(empty, services, empty)
        val file = worker { exportBackup(automatic) }
        assertFalse(file.text.asObject().getValue("settings").jsonObject.containsKey("activeAsrProviderId"))
        val preview = worker { previewBackup(saved, backup("""{"defaultSubtitleExportFormat":"vtt","activeAsrProviderId":""}""")) }
        assertNull(preview.update.selectedTranscription)
        val subtitle = subtitleJson.decodeFromString<SubtitlePreferences>(preview.writes().string(SUBTITLE_SETTINGS))
        assertEquals("vtt", subtitle.downloadFormat)
    }
}
