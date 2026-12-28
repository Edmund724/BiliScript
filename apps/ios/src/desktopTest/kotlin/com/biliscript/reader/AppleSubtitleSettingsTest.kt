@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.*
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import javax.imageio.ImageIO
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleSubtitleSettingsTest {
    private fun custom(
        endpoint: String = "https://service.test/v1", key: String = "device-only", protocol: String = "openai",
        enabled: Boolean = true
    ) = ChatModel(
        endpoint, "reader", key, true, "service", "原有服务", "custom", protocol,
        listOf("reader", "translation"), enabled, true
    )

    private val existing = custom()
    private val saved = SavedModels(listOf(existing), 0)
    private val empty = SavedModels(emptyList(), -1)

    @Test fun workerDefaultsApplyOnlyToNewUsersAndOldServicesCannotBeSilentlyReplaced() = runBlocking {
        withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform) {
            val fresh = SubtitlePreferences.initial(empty)
            val defaults = evaluateWorker(buildJsonObject {}, """
                return JSON.stringify(await biliscriptCore.settings.getSettings());
            """).asObject()
            assertEquals(defaults.string("subtitleTranslateProviderId"), fresh.providerId)
            assertEquals(defaults.string("subtitleTranslateModel"), fresh.model)
            assertEquals(defaults.string("readerBilingualTargetLang"), fresh.targetLanguage)
            assertEquals(defaults.string("defaultSubtitleExportFormat"), fresh.exportFormat)
            assertEquals(defaults.getValue("includeDateInFilename").jsonPrimitive.boolean, fresh.includeDateInFilename)
            assertEquals(defaults.getValue("includeTimestampInBody").jsonPrimitive.boolean, fresh.includeTimestampInBody)
            val catalog = subtitleCatalog(saved)
            assertEquals(catalog.options.indexTranslateDefaultModel, fresh.model)
            assertEquals(setOf("srt", "vtt", "txt"), catalog.options.subtitleExportFormats.map { it.value }.toSet())
            assertTrue(catalog.providers.single().translationAvailable)
            val original = SubtitlePreferences.initial(saved)
            assertEquals("service", original.providerId)
            assertEquals("reader", original.model)
            val service = checkNotNull(original.translator(saved))
            assertTrue(service.forSubtitles && service.enableCostGuard)
            assertFalse(saved.permits(service))
            val encoded = Json.encodeToString(original)
            assertFalse(encoded.contains(existing.baseUrl))
            assertFalse(encoded.contains(existing.apiKey))
            assertFalse(encoded.contains(existing.credentialRef))
            val restored = Json.decodeFromString<SubtitlePreferences>(encoded)
            assertTrue(service.matches(restored.translator(saved)))
            assertNull(restored.translator(empty))
            assertNull(restored.translator(SavedModels(listOf(custom(key = "")), 0)))
            assertNull(restored.translator(SavedModels(listOf(custom(enabled = false)), -1)))
            assertNull(restored.translator(SavedModels(listOf(custom(endpoint = "https://other.test/v1")), 0)))
            assertNull(restored.translator(SavedModels(listOf(custom(protocol = "anthropic")), 0)))
            assertNull(SubtitlePreferences.initial(SavedModels(listOf(existing), -1)).translator(saved))
        }
    }

    @Test fun sharedSubtitleSettingsChangeModelLanguageAndExportOptionsOnNarrowScreens() {
        val menu = runBlocking {
            withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform) { subtitleCatalog(saved) }
        }
        var value by mutableStateOf(SubtitlePreferences())
        runDesktopComposeUiTest(width = 320, height = 580) {
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) {
                    Column(Modifier.biliVerticalScroll().padding(BiliScriptTheme.pageGutter)) {
                        SubtitlePreferencePanel(saved, menu, value) { value = it }
                    }
                }
            }
            onNodeWithTag("settings_translate_provider_picker").performScrollTo().performClick()
            onNodeWithText("原有服务").performClick()
            onNodeWithTag("settings_translate_model_picker").assertTextContains("reader").performClick()
            onNodeWithText("translation").performClick()
            onNodeWithTag("settings_target_lang_picker").performScrollTo().performClick()
            onNodeWithText(menu.options.targetLanguages.single { it.value == "ja" }.label).performScrollTo().performClick()
            onNodeWithText("VTT").performScrollTo().performClick()
            onNodeWithTag("settings_subtitle_include_date").performScrollTo().assertIsOn().performClick()
            onNodeWithTag("settings_subtitle_include_timestamp").performScrollTo().assertIsOn().performClick()
            val file = File("build/reports/settings-screenshots/apple-subtitle-320.png")
            file.parentFile.mkdirs()
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png", file))
            runOnIdle {
                val model = checkNotNull(value.translator(saved))
                assertEquals("translation", model.name)
                assertEquals("reader", saved.current?.name)
                assertEquals("ja", value.targetLanguage)
                assertEquals("vtt", value.exportFormat)
                assertFalse(value.includeDateInFilename)
                assertFalse(value.includeTimestampInBody)
            }
            onNodeWithTag("settings_translate_provider_picker").performScrollTo().performClick()
            onNodeWithText(menu.options.indexTranslateLabel).performClick()
            runOnIdle {
                assertEquals(INDEX_TRANSLATE_ID, value.translator(saved)?.providerId)
                assertEquals("ja", value.targetLanguage)
                assertEquals("vtt", value.exportFormat)
            }
        }
    }

    private class IndexService : ReaderSource {
        override val link: String? = null
        override val model: ChatModel? = null
        override val subtitlePreferences = SubtitlePreferences(targetLanguage = "ja")
        override val translator = checkNotNull(subtitlePreferences.translator(SavedModels(emptyList(), -1)))
        override val idle get() = !inUse
        override fun loadSource() = asset("biliscript-core.js")
        var headers = emptyMap<String, String>()
        var endpoint = ""
        private var inUse = false
        private var body: ByteArray? = null
        override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
            js.function("__httpReserve") { "index" }
            js.asyncFunction("__httpOpen") { args ->
                val options = (args[1] as String).asObject()
                check(!inUse && endpoint.isEmpty())
                inUse = true
                endpoint = options.string("url")
                headers = generationModel().requestHeaders(
                    ModelRequest.GENERATE, endpoint, options.string("method"), options.getValue("headers").jsonObject
                )
                val request = (args[2] as UByteArray).asByteArray().decodeToString().asObject()
                check(request.string("model") == translator.name)
                val data = """data: {"choices":[{"delta":{"content":"[{\"id\":\"0\",\"translation\":\"公開字幕\"}]"}}]}"""
                body = "$data\n\ndata: [DONE]\n\n".encodeToByteArray()
                buildJsonObject {
                    put("url", endpoint)
                    put("status", 200)
                    putJsonObject("headers") { put("content-type", "text/event-stream") }
                }.toString()
            }
            js.asyncFunction("__httpRead") { body?.asUByteArray().also { body = null } }
            js.function("__httpCancel") { inUse = false }
        }
    }

    @Test fun builtInTranslationUsesTheOfficialWorkerWithoutAnyBiliLoginOrModelCredential() = runBlocking {
        withTimeout(20000) {
            val source = IndexService()
            Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
                val reader = CoreReader(thread, source, ::installPlatform)
                try {
                    reader.evaluateWorker(buildJsonObject {}, """
                        globalThis.session = {clip:{
                            selectedSubtitleId:"zh",selectedSubtitleLang:"zh",
                            subtitleBody:[{from:0,to:4,content:"公开字幕"}]
                        }};
                        globalThis.loadedTracks = new Map();
                        return "ready";
                    """)
                    val track = Transcript("zh", listOf(Cue(0.0, 4.0, "公开字幕")))
                    assertNull(reader.modelName)
                    assertEquals("ja", reader.translationTargets(track).default)
                    assertEquals(listOf("公開字幕"), reader.translate(track, "ja") {})
                    assertEquals("https://index-translate.bilibili.com/v1/chat/completions", source.endpoint)
                    assertEquals("Index-Translate-Client/1.0", source.headers["user-agent"])
                    assertEquals(INDEX_TRANSLATE_ORIGIN, source.headers["origin"])
                    assertTrue(source.headers.keys.none { it.equals("cookie", true) || it.equals("authorization", true) })
                    assertTrue(source.idle)
                    assertTrue(runCatching {
                        source.translator.requestHeaders(ModelRequest.GENERATE, source.endpoint + "?redirect=1", "POST", buildJsonObject {})
                    }.isFailure)
                } finally {
                    reader.close()
                }
            }
        }
    }

    private class Archive : TranslationArchive {
        val rows = ConcurrentHashMap<Triple<String, String, String>, String>()
        override fun readTranslation(clip: String, track: String, target: String) = rows[Triple(clip, track, target)]
        override fun saveTranslation(clip: String, track: String, target: String, data: String): Boolean {
            rows[Triple(clip, track, target)] = data
            return true
        }
    }

    @Test fun savedTranslationIsBoundToOriginalCuesModelAndTrackButNotToTheSecret() = runBlocking {
        val archive = Archive()
        val store = TranslationStore(archive, "clip")
        val source = Transcript("zh", listOf(Cue(0.0, 2.5, "测试📚"), Cue(2.5, 3.7, "结束")))
        val value = source.translated("en", listOf("Check 📚", "End"))
        val profile = existing.translationProfile
        assertTrue(store.save(source, value, profile))
        val row = archive.rows.values.single()
        assertFalse(row.contains(existing.apiKey) || row.contains(existing.credentialRef))
        assertFalse(row.contains(existing.baseUrl) || row.contains("测试"))
        val restored = TranslationStore(archive, "clip")
        assertEquals(value, restored.read(source, "en", custom(key = "other").translationProfile))
        assertNull(restored.read(source, "ja", profile))
        assertNull(restored.read(source.copy(code = "other"), "en", profile))
        assertNull(restored.read(source.copy(cues = listOf(Cue(0.0, 2.5, "新版"), source.cues.last())), "en", profile))
        assertNull(restored.read(source.copy(cues = listOf(Cue(0.0, 2.0, "测试📚"), source.cues.last())), "en", profile))
        assertNull(restored.read(source, "en", existing.subtitleModel("translation").translationProfile))
        assertNull(restored.read(source, "en", custom(protocol = "anthropic").translationProfile))
        archive.rows[Triple("clip", "zh", "en")] = "broken"
        assertNull(restored.read(source, "en", profile))
    }

    private class Reading(val host: DesktopSession, archive: Archive, val track: Transcript) : Reader by host.reader {
        override val translations = TranslationStore(archive, "clip")

        @Composable fun Content() {
            val scope = rememberCoroutineScope()
            val state = remember(this) { TranslationState(this, scope, track) }
            LaunchedEffect(state) { state.configure() }
            Column {
                state.Switch(true)
                state.Status(true)
                Text(state.display.cues.first().content)
            }
        }
    }

    @Test fun revisitingACompleteTranslationOffersItBeforeAnotherChargeOrRequest() {
        val archive = Archive()
        DesktopSession { yield() }.use { first ->
            DesktopSession { error("已保存的译文不应发起新请求") }.use { second ->
                val original = runBlocking { first.reader.open().tracks.first() }
                val reopened = runBlocking { second.reader.open().tracks.first() }
                val model = checkNotNull(first.replay.model)
                second.replay.model = ChatModel(model.baseUrl, model.name, "rotated", true)
                var active by mutableStateOf(Reading(first, archive, original))
                runDesktopComposeUiTest(width = 360, height = 600) {
                    setContent { SampleTheme(ReaderThemeMode.LIGHT) { active.Content() } }
                    waitUntil(timeoutMillis = 15000) {
                        onAllNodesWithTag("subtitle_translation_toggle").fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("subtitle_translation_toggle").performClick()
                    waitUntil(timeoutMillis = 20000) {
                        archive.rows.size == 1 && onAllNodesWithTag("translated").fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("translated").assertIsSelected()
                    runOnIdle { active = Reading(second, archive, reopened) }
                    waitUntil(timeoutMillis = 15000) {
                        onAllNodes(hasTestTag("original") and isSelected()).fetchSemanticsNodes().isNotEmpty()
                    }
                    onNodeWithTag("translated").performClick()
                    onNodeWithText("示例译文", substring = true).assertIsDisplayed()
                    runOnIdle {
                        assertNull(second.reader.costPrompt.value)
                        assertTrue(second.replay.messages.isEmpty())
                    }
                }
            }
        }
    }
}
