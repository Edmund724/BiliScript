package com.biliscript.android

import androidx.activity.OnBackPressedDispatcher
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.SettingsRoute
import com.biliscript.android.ui.settings.SettingsScreen
import com.biliscript.mobile.settings.SettingsSearchAnchorActiveKey
import com.biliscript.mobile.settings.SettingsSearchIndex
import com.biliscript.mobile.settings.SettingsSearchPlatform
import com.biliscript.mobile.settings.SettingsSearchSegment
import com.biliscript.mobile.settings.SettingsSection
import com.biliscript.mobile.settings.highlightSettingsSearchText
import com.biliscript.android.ui.settings.parseSettingsSearchIndexJson
import com.biliscript.mobile.settings.resolveSettingsSearchEntries
import com.biliscript.mobile.settings.searchSettingsEntries
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class SettingsSearchTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private inline fun withIsolatedEnvironment(
        block: (NativeStorage, ReaderHost, ReaderStore) -> Unit
    ) {
        val database = "settings-search-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        context.applicationContext
            .getSharedPreferences(UiBootstrapPrefs.PREFS_NAME, android.content.Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val storage = NativeStorage(context, database)
        val http = NativeHttp()
        val host = ReaderHost(context, storage, http = http)
        val store = ReaderStore(context, host, prefs)
        try {
            block(storage, host, store)
            composeRule.waitForIdle()
        } finally {
            store.close()
            runBlocking { host.close() }
            http.close()
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    private fun readAssetIndex(): SettingsSearchIndex {
        val raw = context.assets.open("settings-search-index.json")
            .bufferedReader(Charsets.UTF_8)
            .use { it.readText() }
        return parseSettingsSearchIndexJson(raw)
    }

    private fun waitForFocused(tag: String) {
        composeRule.waitUntil(5_000) {
            runCatching { composeRule.onNodeWithTag(tag).assertIsFocused() }.isSuccess
        }
    }

    private fun waitForAnchorActive(tag: String) {
        composeRule.waitUntil(5_000) {
            runCatching {
                composeRule.onNodeWithTag(tag)
                    .assert(SemanticsMatcher.expectValue(SettingsSearchAnchorActiveKey, true))
            }.isSuccess
        }
    }

    private fun waitForAnchorInactive(tag: String) {
        composeRule.waitUntil(5_000) {
            runCatching {
                composeRule.onNodeWithTag(tag)
                    .assert(SemanticsMatcher.expectValue(SettingsSearchAnchorActiveKey, false))
            }.isSuccess
        }
    }

    private fun waitForTagAbsent(tag: String) {
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty()
        }
    }

    private fun waitForTagPresent(tag: String) {
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun bundledManifestRanksAndroidSettingsLikeReferenceSearch() {
        val index = readAssetIndex()
        val entries = resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, emptyMap(), index)
        val rawAndroidIds = index.items.filter { it.platforms.android != null }.map { it.id }
        assertEquals(rawAndroidIds, entries.map { it.item.id })
        assertTrue(entries.isNotEmpty())
        assertTrue(entries.all { SettingsSection.fromWireOrNull(it.meta.section) != null })

        val exact = searchSettingsEntries(entries, "明暗模式")
        assertEquals("appearance.theme", exact.first().entry.item.id)
        assertEquals(0, exact.first().score)

        val prefix = searchSettingsEntries(entries, "默认")
        assertEquals("search.defaultProvider", prefix.first().entry.item.id)
        assertEquals(1, prefix.first().score)

        val contains = searchSettingsEntries(entries, "暗模")
        assertEquals("appearance.theme", contains.first().entry.item.id)
        assertEquals(2, contains.first().score)

        val alias = searchSettingsEntries(entries, "LICENSE")
        assertEquals("about.license", alias.first().entry.item.id)
        assertEquals(3, alias.first().score)
        assertEquals("feedback.open", searchSettingsEntries(entries, "故障记录").first().entry.item.id)

        val multi = searchSettingsEntries(entries, "外观 色板")
        assertEquals("appearance.palette", multi.first().entry.item.id)
        assertEquals(2, multi.first().score)
        val multiReversed = searchSettingsEntries(entries, "色板 外观")
        assertEquals(multi.map { it.entry.item.id }, multiReversed.map { it.entry.item.id })

        val path = searchSettingsEntries(entries, "配置备份与迁移")
        assertTrue(path.map { it.entry.item.id }.containsAll(listOf("backup.import", "backup.share", "backup.saveLocal")))
        assertTrue(path.all { it.score == 4 })

        assertTrue(searchSettingsEntries(entries, "不存在这个设置zzz").isEmpty())
        assertTrue(searchSettingsEntries(entries, "").isEmpty())
        assertTrue(searchSettingsEntries(entries, "   ").isEmpty())
    }

    @Test
    fun customIndexCoversTiersCapabilitiesAndStableOrdering() {
        val json = """
            {
              "version": 1,
              "items": [
                { "id": "a.exact", "title": "alpha beta", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai" } } },
                { "id": "b.prefix", "title": "alpha", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai" } } },
                { "id": "c.contains", "title": "x alpha y", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai" } } },
                { "id": "d.alias", "title": "other", "aliases": ["alpha"], "path": ["Group"], "platforms": { "android": { "section": "ai" } } },
                { "id": "e.path", "title": "other2", "aliases": [], "path": ["Alpha Path"], "platforms": { "android": { "section": "ai" } } },
                { "id": "f.ext", "title": "alpha", "aliases": [], "path": ["Group"], "platforms": { "extension": { "view": "root" } } },
                { "id": "g.cap", "title": "alpha", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai", "capability": "tts" } } },
                { "id": "h.override", "title": "alpha base", "aliases": [], "path": ["Base"], "platforms": { "android": { "section": "ai", "title": "alpha override", "path": ["Android", "Path"] } } },
                { "id": "i.stable1", "title": "alpha one", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai" } } },
                { "id": "j.stable2", "title": "alpha two", "aliases": [], "path": ["Group"], "platforms": { "android": { "section": "ai" } } }
              ]
            }
        """.trimIndent()
        val index = parseSettingsSearchIndexJson(json)
        val entries = resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, emptyMap(), index)
        assertFalse(entries.any { it.item.id == "f.ext" })
        assertFalse(entries.any { it.item.id == "g.cap" })

        val hits = searchSettingsEntries(entries, "  ALPHA   alpha ")
        assertEquals(
            listOf(
                "b.prefix",
                "i.stable1",
                "j.stable2",
                "a.exact",
                "h.override",
                "c.contains",
                "d.alias",
                "e.path"
            ),
            hits.map { it.entry.item.id }
        )
        assertEquals(listOf(0, 1, 1, 1, 1, 2, 3, 4), hits.map { it.score })

        val multi = searchSettingsEntries(entries, "alpha path")
        assertEquals(listOf("e.path", "h.override"), multi.map { it.entry.item.id })
        assertTrue(multi.all { it.score == 4 })
        assertEquals(multi.map { it.entry.item.id }, searchSettingsEntries(entries, "path alpha").map { it.entry.item.id })

        val withCapability = resolveSettingsSearchEntries(
            SettingsSearchPlatform.ANDROID,
            mapOf("tts" to true),
            index
        )
        assertTrue(withCapability.any { it.item.id == "g.cap" })
        assertEquals(0, searchSettingsEntries(withCapability, "alpha").single { it.entry.item.id == "g.cap" }.score)
        assertFalse(
            resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, mapOf("tts" to false), index)
                .any { it.item.id == "g.cap" }
        )
        val override = withCapability.single { it.item.id == "h.override" }
        assertEquals("alpha override", override.title)
        assertEquals(listOf("Android", "Path"), override.path)

        val extensionEntries = resolveSettingsSearchEntries(SettingsSearchPlatform.EXTENSION, emptyMap(), index)
        assertEquals(listOf("f.ext"), extensionEntries.map { it.item.id })

        val invalidCapability = """
            {
              "version": 1,
              "items": [
                { "id": "bad", "title": "bad", "aliases": [], "path": [], "platforms": { "android": { "section": "ai", "capability": "unknown" } } }
              ]
            }
        """.trimIndent()
        assertTrue(runCatching { parseSettingsSearchIndexJson(invalidCapability) }.isFailure)
        val invalidVersion = """{ "version": 2, "items": [] }"""
        assertTrue(runCatching { parseSettingsSearchIndexJson(invalidVersion) }.isFailure)
    }

    @Test
    fun highlightMatchesCaseInsensitivelyAndMergesOverlaps() {
        assertEquals(
            listOf(SettingsSearchSegment("AbC", true), SettingsSearchSegment(" tail", false)),
            highlightSettingsSearchText("AbC tail", "abc")
        )
        assertEquals(
            listOf(SettingsSearchSegment("x", false), SettingsSearchSegment("abc", true)),
            highlightSettingsSearchText("xabc", "ab bc")
        )
        assertEquals(
            listOf(SettingsSearchSegment("foobar", true)),
            highlightSettingsSearchText("foobar", "foo bar")
        )
        assertEquals(
            listOf(SettingsSearchSegment("No match", false)),
            highlightSettingsSearchText("No match", "zzz")
        )
        assertEquals(
            listOf(SettingsSearchSegment("text", false)),
            highlightSettingsSearchText("text", "   ")
        )
        assertEquals(
            listOf(SettingsSearchSegment("", false)),
            highlightSettingsSearchText("", "abc")
        )
    }

    @Test
    fun compactSearchNavigatesHighlightsRestoresAndBackClosesSearchFirst() {
        withIsolatedEnvironment { _, _, store ->
            var rootBackCount = 0
            lateinit var back: OnBackPressedDispatcher
            composeRule.setContent {
                back = checkNotNull(LocalOnBackPressedDispatcherOwner.current).onBackPressedDispatcher
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(412.dp, 915.dp))) {
                    BiliScriptTheme(settings.readerTheme, settings.readerPalette, settings.readerFontSizeScale) {
                        SettingsScreen(
                            route = SettingsRoute(),
                            store = store,
                            onBack = { rootBackCount++ },
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }
            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.waitForIdle()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_empty").assertDoesNotExist()
            composeRule.onNodeWithTag("settings_search_result_appearance.theme").assertDoesNotExist()

            composeRule.onNodeWithTag("settings_search_input").performTextInput("明暗模式")
            waitForTagPresent("settings_search_result_appearance.theme")
            composeRule.onNodeWithTag("settings_search_result_appearance.theme")
                .assertIsDisplayed()
                .performClick()
            waitForTagPresent("settings_panel_appearance")
            waitForAnchorActive("settings_theme_segment")
            waitForAnchorInactive("settings_theme_segment")
            composeRule.onNodeWithTag("settings_search_input").assertDoesNotExist()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_input").performTextInput("没有这个设置xyz")
            waitForTagPresent("settings_search_empty")
            composeRule.onNodeWithTag("settings_search_empty")
                .assertIsDisplayed()
                .assertTextEquals("没有找到与“没有这个设置xyz”相关的设置。试试缩短关键词。")
            composeRule.onNodeWithTag("settings_search_clear").performClick()
            waitForTagAbsent("settings_search_empty")
            composeRule.onNodeWithTag("settings_search_result_appearance.theme").assertDoesNotExist()
            waitForFocused("settings_search_input")

            composeRule.onNodeWithTag("settings_search_input").performTextInput("明暗模式")
            waitForTagPresent("settings_search_result_appearance.theme")
            composeRule.runOnIdle { back.onBackPressed() }
            waitForTagAbsent("settings_search_input")
            composeRule.onNodeWithTag("settings_panel_appearance").assertIsDisplayed()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_input").performTextInput("明暗模式")
            composeRule.runOnIdle { back.onBackPressed() }
            waitForTagAbsent("settings_search_input")
            composeRule.onNodeWithTag("settings_panel_appearance").assertIsDisplayed()
            composeRule.runOnIdle { back.onBackPressed() }
            waitForTagPresent("settings_root_view")
            assertEquals(0, rootBackCount)

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.runOnIdle { back.onBackPressed() }
            waitForTagAbsent("settings_search_view")
            composeRule.onNodeWithTag("settings_root_view").assertIsDisplayed()
            assertEquals(0, rootBackCount)
            composeRule.onNodeWithTag("settings_back_button").performClick()
            composeRule.waitForIdle()
            assertEquals(1, rootBackCount)
        }
    }

    @Test
    fun searchKeyboardActionsOpenSelectionAndEscapeCloses() {
        withIsolatedEnvironment { _, _, store ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(412.dp, 915.dp))) {
                    BiliScriptTheme(settings.readerTheme, settings.readerPalette, settings.readerFontSizeScale) {
                        SettingsScreen(
                            route = SettingsRoute(),
                            store = store,
                            onBack = {},
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }
            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.waitForIdle()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_input").performTextInput("长视频用量")
            waitForTagPresent("settings_search_result_ai.costGuard")
            composeRule.onNodeWithTag("settings_search_input").performImeAction()
            waitForTagPresent("settings_panel_ai")
            composeRule.onNodeWithTag("settings_search_input").assertDoesNotExist()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_input").performKeyInput { pressKey(Key.Escape) }
            waitForTagAbsent("settings_search_input")
            composeRule.onNodeWithTag("settings_panel_ai").assertIsDisplayed()

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            val query = "配置备份与迁移"
            composeRule.onNodeWithTag("settings_search_input").performTextInput(query)
            val entries = resolveSettingsSearchEntries(SettingsSearchPlatform.ANDROID, emptyMap(), readAssetIndex())
            val expected = searchSettingsEntries(entries, query)
            assertTrue(expected.size >= 2)
            val firstId = expected[0].entry.item.id
            val secondId = expected[1].entry.item.id
            waitForTagPresent("settings_search_result_$firstId")
            composeRule.onNodeWithTag("settings_search_result_$firstId").assertIsSelected()
            composeRule.onNodeWithTag("settings_search_input").performKeyInput { pressKey(Key.DirectionDown) }
            composeRule.onNodeWithTag("settings_search_result_$secondId").assertIsSelected()
            composeRule.onNodeWithTag("settings_search_input").performKeyInput { pressKey(Key.Enter) }
            waitForTagAbsent("settings_search_input")
            composeRule.onNodeWithTag("settings_panel_storage").assertIsDisplayed()
        }
    }

    @Test
    fun wideLayoutKeepsRailDuringSearchAndSwitchesSectionOnSelection() {
        withIsolatedEnvironment { _, _, store ->
            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(720.dp, 900.dp))) {
                    BiliScriptTheme(settings.readerTheme, settings.readerPalette, settings.readerFontSizeScale) {
                        SettingsScreen(
                            route = SettingsRoute(),
                            store = store,
                            onBack = {},
                            onOpenProviderEditor = { _, _ -> },
                            onOpenAuthLogin = {}
                        )
                    }
                }
            }
            composeRule.waitUntil(5_000) { store.settingsLoaded.value }
            composeRule.waitForIdle()

            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_entry_ai").assertIsSelected()
            composeRule.onNodeWithTag("settings_search_button").assertIsDisplayed().performClick()
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_entry_ai").assertIsSelected()
            composeRule.onNodeWithTag("settings_search_view").assertIsDisplayed()
            waitForFocused("settings_search_input")

            composeRule.onNodeWithTag("settings_search_input").performTextInput("启用联网搜索")
            waitForTagPresent("settings_search_result_search.enabled")
            composeRule.onNodeWithTag("settings_search_result_search.enabled")
                .assertIsDisplayed()
                .performClick()
            waitForTagPresent("settings_panel_overview_chat")
            composeRule.onNodeWithTag("settings_master_pane").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_entry_overview_chat").assertIsSelected()
            composeRule.onNodeWithTag("settings_panel_overview_chat").assertIsDisplayed()
            waitForTagPresent("settings_web_search_toggle")
            waitForAnchorActive("settings_web_search_toggle")

            composeRule.onNodeWithTag("settings_search_button").performClick()
            waitForFocused("settings_search_input")
            composeRule.onNodeWithTag("settings_search_close_button").performClick()
            waitForTagAbsent("settings_search_view")
            composeRule.onNodeWithTag("settings_panel_overview_chat").assertIsDisplayed()
            composeRule.onNodeWithTag("settings_entry_overview_chat").assertIsSelected()
        }
    }
}
