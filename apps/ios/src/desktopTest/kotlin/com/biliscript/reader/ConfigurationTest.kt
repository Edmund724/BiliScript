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
}
