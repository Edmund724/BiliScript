package com.biliscript.android

import android.content.Intent
import androidx.core.content.IntentCompat
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.export.CONFIG_BACKUP_MAX_BYTES
import com.biliscript.android.export.CONFIG_BACKUP_MIME_TYPE
import com.biliscript.android.export.ConfigBackupExporter
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SlashSkillItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.settings.ProviderEditorDraft
import com.biliscript.android.ui.settings.ProviderEditorScreenContent
import com.biliscript.android.ui.settings.SettingsScreen
import com.biliscript.android.ui.settings.buildDraftFromExisting
import com.biliscript.android.ui.settings.decodeTencentCredentialsJson
import com.biliscript.android.ui.settings.encodeTencentCredentialsJson
import com.biliscript.android.ui.settings.formatProviderFailureMessage
import com.biliscript.android.ui.settings.validateHttpsBaseUrl
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.File
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class SettingsCenterAndBackupTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private inline fun withIsolatedEnvironment(
        block: (NativeStorage, ReaderHost, ReaderStore) -> Unit
    ) {
        val database = "settings-center-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        context.applicationContext
            .getSharedPreferences(UiBootstrapPrefs.PREFS_NAME, android.content.Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage)
        val store = ReaderStore(context, host, prefs)
        try {
            block(storage, host, store)
        } finally {
            runCatching { composeRule.waitForIdle() }
            store.close()
            runBlocking { host.close() }
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    @Test
    fun fiveSettingsGroupsMasterDetailRenderAndPersistUpdates() {
        withIsolatedEnvironment { _, _, store ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))
                ) {
                    BiliScriptTheme(
                        mode = settings.readerTheme,
                        palette = settings.readerPalette,
                        fontSizeScale = settings.readerFontSizeScale
                    ) {
                        SettingsScreen(
                            route = SettingsRoute(initialGroup = "appearance"),
                            store = store,
                            onBack = {},
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }

            // >= 600.dp renders Master-Detail simultaneously
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_detail_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_panel_appearance").assertIsDisplayed()

            // Group 1: Appearance & Typography
            composeRule.onNodeWithText("深色").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerTheme == ReaderThemeMode.DARK }
            composeRule.onNodeWithText("Editorial").performClick()
            composeRule.waitUntil(5_000) { store.settings.value.readerPalette == ReaderPalette.EDITORIAL }
            composeRule.onNodeWithTag("settings_bilingual_subtitles_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.bilingualSubtitles }
            composeRule.onNodeWithText("译文优先").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.bilingualDisplayOrder == "translation-first" }

            // Group 2: AI & Overview + Slash skills
            composeRule.onNodeWithTag("settings_group_ai").performClick()
            composeRule.onNodeWithTag("settings_panel_ai").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_overview_comments_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.summaryIncludeComments }
            composeRule.onNodeWithTag("settings_cost_guard_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.enableCostGuard }

            composeRule.onNodeWithTag("slash_skill_add_button").performScrollTo().performClick()
            composeRule.onNodeWithTag("slash_skill_dialog_command").performTextInput("digest")
            composeRule.onNodeWithTag("slash_skill_dialog_name").performTextInput("精简提纲")
            composeRule.onNodeWithTag("slash_skill_dialog_template").performTextInput("输出三点提纲")
            composeRule.onNodeWithTag("slash_skill_dialog_save").performClick()
            composeRule.waitUntil(5_000) {
                store.settings.value.slashSkills.any { it.command == "digest" }
            }

            // Group 3: Subtitle & ASR
            composeRule.onNodeWithTag("settings_group_subtitle_asr").performClick()
            composeRule.onNodeWithTag("settings_panel_subtitle_asr").assertIsDisplayed()
            composeRule.onNodeWithText("全部自动").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.asrAutoFallback == "always" }
            composeRule.onNodeWithText("VTT").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.defaultSubtitleExportFormat == "vtt" }

            // Group 4: Notes & Export
            composeRule.onNodeWithTag("settings_group_notes").performClick()
            composeRule.onNodeWithTag("settings_panel_notes").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_note_date_filename_toggle").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { !store.settings.value.noteIncludeDateInFilename }
            composeRule.onNodeWithTag("settings_obsidian_vault_input").performScrollTo().performTextInput("StudyVault")
            composeRule.onNodeWithTag("settings_obsidian_folder_input").performScrollTo().performTextInput("Videos/Bili")
            composeRule.onNodeWithTag("settings_obsidian_save").performScrollTo().performClick()
            composeRule.waitUntil(5_000) {
                store.settings.value.obsidianVaultName == "StudyVault" &&
                    store.settings.value.obsidianFolder == "Videos/Bili"
            }

            // Group 5: Storage & Backup + About version
            composeRule.onNodeWithTag("settings_group_storage").performClick()
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_chat_history_50").performScrollTo().performClick()
            composeRule.waitUntil(5_000) { store.settings.value.chatHistoryMaxCount == 50 }
            composeRule.onNodeWithTag("settings_about_version").performScrollTo().assertIsDisplayed()

            // Verify persisted round-trip from SQLite/core-worker
            runBlocking {
                val persisted = store.refreshSettings().getOrThrow()
                assertEquals(ReaderThemeMode.DARK, persisted.readerTheme)
                assertEquals(ReaderPalette.EDITORIAL, persisted.readerPalette)
                assertTrue(persisted.bilingualSubtitles)
                assertEquals("translation-first", persisted.bilingualDisplayOrder)
                assertTrue(persisted.summaryIncludeComments)
                assertTrue(persisted.enableCostGuard)
                assertTrue(persisted.slashSkills.any { it.command == "digest" && it.template == "输出三点提纲" })
                assertEquals("always", persisted.asrAutoFallback)
                assertEquals("vtt", persisted.defaultSubtitleExportFormat)
                assertFalse(persisted.noteIncludeDateInFilename)
                assertEquals("StudyVault", persisted.obsidianVaultName)
                assertEquals("Videos/Bili", persisted.obsidianFolder)
                assertEquals(50, persisted.chatHistoryMaxCount)
            }
        }
    }

    @Test
    fun providerEditorDirtyConfirmationSavedKeyNonEchoTencentPackingAndLanError() {
        // Pure HTTPS validation
        assertNull(validateHttpsBaseUrl("https://api.deepseek.com/v1"))
        assertNotNull(validateHttpsBaseUrl("http://localhost:8080/v1"))
        assertNotNull(validateHttpsBaseUrl("https://api.example.com/v1?token=1"))

        // Tencent ASR triple credential JSON packing & validation
        val packedWithApp = encodeTencentCredentialsJson("AKID_DEMO", "SEC_DEMO", "12500001")
        val parsedWithApp = JSONObject(packedWithApp)
        assertEquals("AKID_DEMO", parsedWithApp.getString("secretId"))
        assertEquals("SEC_DEMO", parsedWithApp.getString("secretKey"))
        assertEquals("12500001", parsedWithApp.getString("appId"))
        assertEquals("12500001", decodeTencentCredentialsJson(packedWithApp).appId)

        val packedNoApp = encodeTencentCredentialsJson("AKID_ONLY", "SEC_ONLY", "")
        assertFalse(JSONObject(packedNoApp).has("appId"))

        val partialTencentDraft = ProviderEditorDraft(
            id = "tencent-asr",
            presetId = "tencent-asr",
            type = "tencent-asr",
            baseUrl = "https://asr.tencentcloudapi.com",
            tencentSecretId = "AKID_ONLY",
            tencentSecretKey = ""
        )
        assertNotNull(partialTencentDraft.resolveCredentialError(ProviderFamily.ASR))
        val validTencentDraft = partialTencentDraft.copy(tencentSecretKey = "SEC_ONLY", tencentAppId = "125123")
        assertNull(validTencentDraft.resolveCredentialError(ProviderFamily.ASR))
        assertEquals(
            encodeTencentCredentialsJson("AKID_ONLY", "SEC_ONLY", "125123"),
            validTencentDraft.toProviderInput(ProviderFamily.ASR).apiKey
        )

        // Android 17 LAN error formatting
        val lanMsg = formatProviderFailureMessage(ProviderFamily.AI, "timeout", isLocalNetworkError = true)
        assertTrue(lanMsg.contains("Android 17"))
        assertTrue(lanMsg.contains("局域网"))

        // Compose UI check: saved key never echoed, dirty leave confirm dialog, LAN failure banner
        val existing = ProviderItem(
            id = "demo-ai",
            name = "Demo AI",
            baseUrl = "https://demo.local/v1",
            presetId = "custom",
            models = listOf("demo-model"),
            protocol = "openai",
            enabled = true,
            requiresKey = true,
            hasSavedKey = true
        )
        val seed = buildDraftFromExisting(existing)
        assertEquals("", seed.apiKeyInput)

        var backCalled = false
        composeRule.setContent {
            var draft by remember { mutableStateOf(seed) }
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                ProviderEditorScreenContent(
                    family = ProviderFamily.AI,
                    loading = false,
                    loadError = null,
                    isEditing = true,
                    hasSavedKey = true,
                    originalBaseUrl = existing.baseUrl,
                    presets = emptyList(),
                    draft = draft,
                    initialDraft = seed,
                    onDraftChange = { draft = it },
                    onSelectPresetForCreate = {},
                    testing = false,
                    testResult = ProviderTestResult(
                        ok = false,
                        error = "AI 服务连接失败",
                        isLocalNetworkError = true
                    ),
                    onTestConnection = {},
                    fetchingModels = false,
                    remoteModels = emptyList(),
                    remoteModelsError = null,
                    remoteModelsLocalError = false,
                    onFetchRemoteModels = {},
                    saving = false,
                    saveError = null,
                    onSave = {},
                    onBack = { backCalled = true }
                )
            }
        }

        // Saved key placeholder shown, never echoed
        composeRule.onNodeWithText("已保存密钥（留空保持不变）").assertIsDisplayed()
        // Android 17 LAN error banner displayed
        composeRule.onNodeWithTag("provider_test_error").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Android 17 局域网访问限制提示").assertIsDisplayed()

        // Make form dirty and verify leave confirmation dialog
        composeRule.onNodeWithTag("provider_field_name").performScrollTo().performTextInput(" Edited")
        composeRule.onNodeWithTag("provider_editor_back").performClick()
        composeRule.onNodeWithText("放弃未保存的修改？").assertIsDisplayed()
        assertFalse(backCalled)

        // Stay on screen first
        composeRule.onNodeWithText("继续编辑").performClick()
        assertFalse(backCalled)

        // Confirm discard
        composeRule.onNodeWithTag("provider_editor_back").performClick()
        composeRule.onNodeWithText("放弃修改").performClick()
        assertTrue(backCalled)
    }

    @Test
    fun cacheLruTrimAndClearDerivedCachePreservesUserAssets() = runBlocking {
        withIsolatedEnvironment { storage, _, store ->
            // Seed evictable cache entries totaling 80 MiB (> 50 MiB budget)
            val runtime = CoreRuntime(context) { storage.bind(this) }
            try {
                runtime.evaluate(
                    """
                    (async () => {
                        const s = biliscriptCore.storage;
                        const chunk = 20 * 1024 * 1024;
                        await s.writeCacheEntry("cache_a", "a", { family: "sub", clipKey: "clipA", nowMs: 1, bytes: chunk });
                        await s.writeCacheEntry("cache_b", "b", { family: "sub", clipKey: "clipB", nowMs: 2, bytes: chunk });
                        await s.writeCacheEntry("cache_c", "c", { family: "sub", clipKey: "clipC", nowMs: 3, bytes: chunk });
                        await s.writeCacheEntry("cache_d", "d", { family: "sub", clipKey: "clipD", nowMs: 4, bytes: chunk });
                        return "ok";
                    })()
                    """.trimIndent()
                )
            } finally {
                runtime.close()
            }

            // Seed protected user assets (note draft + conversation)
            val clipKey = "bilibili|BV1assetTest|1"
            val conversationId = "conv-preserved-1"
            store.saveNoteDraft(clipKey, "# My Important Note").getOrThrow()
            store.saveConversation(
                JSONObject()
                    .put("id", conversationId)
                    .put("kind", "chat")
                    .put("contextKey", clipKey)
                    .put("isVideoContext", true)
                    .put("title", "重要对话")
                    .put("createdAt", 1700000000000L)
                    .put("updatedAt", 1700000000000L)
                    .put(
                        "messages",
                        JSONArray().put(JSONObject().put("role", "user").put("content", "请保留这条对话"))
                    )
            ).getOrThrow()

            val initialBytes = store.refreshCacheBytes().getOrThrow()
            assertEquals(80L * 1024L * 1024L, initialBytes)

            // Updating videoCacheMaxMb to 50 triggers LRU trim automatically and refreshes cacheBytes
            store.updateSettings(JSONObject().put("videoCacheMaxMb", 50)).getOrThrow()
            val trimmedBytes = store.cacheBytes.value
            assertTrue("Expected trimmedBytes <= 50 MiB, got $trimmedBytes", trimmedBytes <= 50L * 1024L * 1024L)
            assertTrue("Expected some cache retained within 50 MiB, got $trimmedBytes", trimmedBytes > 0L)

            // Seed an expired temporary backup file to verify clearDerivedCache cleans exports too
            val exportsDir = File(context.cacheDir, ArtifactExporter.EXPORTS_DIR_NAME).apply { mkdirs() }
            val expiredExport = File(exportsDir, "stale-clear-${UUID.randomUUID()}.json").apply {
                writeText("{}", Charsets.UTF_8)
                setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
            }
            try {
                // Clear derived cache zeroes cache bytes while preserving notes & conversations
                val afterClear = store.clearDerivedCache().getOrThrow()
                assertEquals(0L, afterClear)
                assertEquals(0L, store.cacheBytes.value)
                assertFalse("Expired backup temp file should be cleaned on clearDerivedCache", expiredExport.exists())
            } finally {
                expiredExport.delete()
            }

            val verifyRuntime = CoreRuntime(context) { storage.bind(this) }
            try {
                val keysRaw = verifyRuntime.evaluate("biliscriptCore.storage.listKeys('user-asset').then(JSON.stringify)")
                val assetKeys = JSONArray(keysRaw)
                assertTrue("User assets must survive clearDerivedCache", assetKeys.length() >= 2)

                val convRaw = verifyRuntime.evaluate(
                    "biliscriptCore.reader.history.loadConversation(${JSONObject.quote(clipKey)}, ${JSONObject.quote(conversationId)}).then(v => JSON.stringify(v ?? null))"
                )
                assertFalse("Saved conversation must survive clearDerivedCache", convRaw == "null")
                val restoredConv = JSONObject(convRaw)
                assertEquals("重要对话", restoredConv.getString("title"))
                assertEquals(
                    "请保留这条对话",
                    restoredConv.getJSONArray("messages").getJSONObject(0).getString("content")
                )
            } finally {
                verifyRuntime.close()
            }
        }
    }

    @Test
    fun configBackupRedactionSizeLimitTempCleanupAndRoundTripImport() = runBlocking {
        val secretMarker = "sk-topsecret-${UUID.randomUUID()}"
        var exportedJson = ""

        withIsolatedEnvironment { _, _, sourceStore ->
            sourceStore.saveProviders(
                ProviderFamily.AI,
                listOf(
                    ProviderInput(
                        id = "demo-provider",
                        name = "Demo Provider",
                        baseUrl = "https://api.example.com/v1",
                        presetId = "custom",
                        models = listOf("model-alpha", "model-beta"),
                        protocol = "openai",
                        enabled = true,
                        requiresKey = true,
                        apiKey = secretMarker
                    )
                )
            ).getOrThrow()

            sourceStore.updateSettings(
                JSONObject()
                    .put("readerTheme", "dark")
                    .put("readerPalette", "editorial")
                    .put("readerFontSizeScale", 115)
                    .put("defaultModel", "demo-provider")
                    .put("defaultAiModel", "model-beta")
                    .put("obsidianVaultName", "MainVault")
                    .put(
                        "slashSkills",
                        JSONArray().put(
                            SlashSkillItem(
                                id = "custom:tldr",
                                command = "tldr",
                                name = "一句话概括",
                                description = "提炼核心结论",
                                template = "请用一句话概括视频结论",
                                enabled = true
                            ).toJson()
                        )
                    )
            ).getOrThrow()

            exportedJson = sourceStore.exportRedactedSettingsJson().getOrThrow()
            assertFalse(exportedJson.contains(secretMarker))

            // Kotlin-side defense-in-depth redaction check passes for valid export
            val redactionCheck = ConfigBackupExporter.verifyRedactedBackupJson(exportedJson)
            assertTrue("Expected redaction ok, violations: ${redactionCheck.violations}", redactionCheck.ok)

            // Rejects leaked apiKey
            val leakedKey = JSONObject(exportedJson).apply {
                getJSONObject("providers").getJSONArray("ai").getJSONObject(0).put("apiKey", "leaked-key")
            }
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(leakedKey.toString()).ok)

            // Rejects includesSecrets == true
            val secretFlagTrue = JSONObject(exportedJson).put("includesSecrets", true)
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(secretFlagTrue.toString()).ok)

            // Rejects leaked Bilibili auth cookie fields
            val leakedBili = JSONObject(exportedJson).apply {
                getJSONObject("settings").put("SESSDATA", "cookie-val")
            }
            assertFalse(ConfigBackupExporter.verifyRedactedBackupJson(leakedBili.toString()).ok)

            // Rejects > 1 MiB payload
            val oversized = ByteArray(CONFIG_BACKUP_MAX_BYTES + 16) { 'a'.code.toByte() }
            assertTrue(
                ConfigBackupExporter.readUtf8WithinLimit(ByteArrayInputStream(oversized)).isFailure
            )

            // Temp export file creation, expired cleanup (> 24h), and FileProvider share intent via unified ArtifactExporter seam
            val exportsDir = File(context.cacheDir, ArtifactExporter.EXPORTS_DIR_NAME).apply { mkdirs() }
            val leakedGuardTarget = File(exportsDir, "leaked-should-not-write.json").apply { delete() }
            val leakedShareResult = runBlocking {
                ConfigBackupExporter.shareRedactedBackup(
                    context = context,
                    redactedJson = leakedKey.toString(),
                    fileName = leakedGuardTarget.name,
                    onDispatchIntent = { _, _ -> error("Unredacted backup must never dispatch share intent") }
                )
            }
            assertTrue(leakedShareResult.isFailure)
            assertFalse("Unredacted backup must never write to disk", leakedGuardTarget.exists())

            val expiredFile = File(exportsDir, "expired-old.json").apply {
                writeText("{}", Charsets.UTF_8)
                setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
            }
            var dispatchedFile: File? = null
            var shareIntent: Intent? = null
            val written = runBlocking {
                ConfigBackupExporter.shareRedactedBackup(
                    context = context,
                    redactedJson = exportedJson,
                    fileName = ConfigBackupExporter.formatBackupFileName(),
                    onDispatchIntent = { file, intent ->
                        dispatchedFile = file
                        shareIntent = intent
                    }
                )
            }.getOrThrow()
            try {
                assertTrue(written.exists())
                assertEquals(written, dispatchedFile)
                assertTrue(written.name.matches(Regex("""biliscript-config-\d{4}-\d{2}-\d{2}\.json""")))
                assertFalse("Expired export file must be auto-cleaned", expiredFile.exists())

                val chooser = shareIntent
                assertNotNull(chooser)
                assertEquals(Intent.ACTION_CHOOSER, chooser!!.action)
                val target = IntentCompat.getParcelableExtra(chooser, Intent.EXTRA_INTENT, Intent::class.java)
                assertNotNull(target)
                assertEquals(Intent.ACTION_SEND, target!!.action)
                assertEquals(CONFIG_BACKUP_MIME_TYPE, target.type)
                assertTrue((target.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
            } finally {
                written.delete()
                expiredFile.delete()
                leakedGuardTarget.delete()
            }
        }

        // Round-trip import into a completely fresh isolated ReaderStore
        val inspection = ConfigBackupExporter.inspectBackupJson(exportedJson).getOrThrow()
        assertFalse(inspection.includesSecrets)
        assertEquals(1, inspection.aiProviderCount)
        assertEquals(1, inspection.slashSkillCount)

        withIsolatedEnvironment { _, _, targetStore ->
            val imported = targetStore.importSettingsJson(exportedJson).getOrThrow()
            assertEquals(ReaderThemeMode.DARK, imported.readerTheme)
            assertEquals(ReaderPalette.EDITORIAL, imported.readerPalette)
            assertEquals(115, imported.readerFontSizeScale)
            assertEquals("demo-provider", imported.defaultModel)
            assertEquals("model-beta", imported.defaultAiModel)
            assertEquals("MainVault", imported.obsidianVaultName)
            assertTrue(imported.slashSkills.any { it.command == "tldr" })

            val providers = targetStore.listProviders(ProviderFamily.AI).getOrThrow()
            assertEquals(1, providers.size)
            assertEquals("demo-provider", providers[0].id)
            assertFalse("Redacted import must not fabricate saved key", providers[0].hasSavedKey)
        }
    }
}
