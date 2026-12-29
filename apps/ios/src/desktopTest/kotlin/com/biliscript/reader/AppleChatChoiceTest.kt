package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleChatChoiceTest {
    private fun account(
        id: String = "deepseek", name: String = "deepseek-v3.2", endpoint: String = DEEPSEEK_BASE,
        key: String = "secret-on-device", guard: Boolean = true, enabled: Boolean = true,
        protocol: String = "openai", models: List<String> = listOf("deepseek-v3.2", "deepseek-chat"),
        revision: String? = null
    ) = ChatModel(
        endpoint, name, key, guard, id, id, id, protocol, models, enabled, true, revision = revision
    )
    private val alternate = account(
        id = "other", name = "family/gpt-5", endpoint = "https://service.test/v1", key = "other-on-device",
        models = listOf("family/gpt-5"), guard = false
    )
    private val existing = account()

    @Test fun workerFiltersChoicesAndRestoresTheReaderConfiguration() = runBlocking {
        DesktopSession { yield() }.use { session ->
            val reader = session.reader
            val before = reader.evaluateWorker(buildJsonObject {}, """
                const original = { settings:{readerTheme:"dark"}, search:[], asr:[], ai:[], untouched:"kept" };
                await biliscriptCore.storage.set("local", "androidConfig", original);
                return JSON.stringify(original);
            """)
            val rows = listOf(
                existing, alternate, account(id = "disabled", enabled = false),
                account(id = "missing", key = ""), account(id = "siliconflow-translate")
            )
            val active = checkNotNull(SavedModels(rows, 0).current)
            assertFalse(active.menuProviders.toString().contains("on-device"))
            assertFalse(active.menuProviders.toString().contains(alternate.credentialRef))
            val picker = reader.chatModelPicker(active)
            assertEquals(setOf("deepseek", "other"), picker.choices.map { it.providerId }.toSet())
            assertEquals("gpt-5", picker.choices.single { it.providerId == "other" }.shortLabel)
            assertEquals("deepseek-v3.2", picker.active?.model)
            assertFalse(picker.overridesThinking)
            val entries = checkNotNull(picker.thinking).entries
            assertTrue(entries.single { it.level == "default" }.effective)
            assertFalse(entries.single { it.level == "default" }.writesPreference)
            assertTrue(entries.single { it.level == "high" }.writesPreference)
            val after = reader.evaluateWorker(buildJsonObject {}, """
                return JSON.stringify(await biliscriptCore.storage.get("local", "androidConfig"));
            """)
            assertEquals(before.asObject(), after.asObject())
        }
    }

    @Test fun sharedMenuPersistsOnlyExplicitThinkingAndKeepsTheNextModelSelection() {
        DesktopSession { yield() }.use { session ->
            val device = EditorDevice(SavedModels(listOf(existing, alternate), 0))
            var active by mutableStateOf(checkNotNull(device.saved.current))
            var busy by mutableStateOf(false)
            var updates = 0
            var managed = false
            val host = AppleChatChoices(device) {
                updates++
                active = checkNotNull(device.readModels().current)
            }
            runDesktopComposeUiTest(width = 360, height = 730) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        CompositionLocalProvider(LocalAppleChatChoices provides host) {
                            AppleChatModelMenu(session.reader, active, busy) { managed = true }
                        }
                    }
                }
                val selector = onNodeWithTag("chat_model_selector")
                fun showChoices() {
                    waitUntil(timeoutMillis = 15000) {
                        onAllNodes(hasTestTag("chat_model_selector") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                    }
                    selector.performClick()
                }
                showChoices()
                onNodeWithTag("chat_thinking_option_default").assertIsSelected().performClick()
                runOnIdle {
                    assertEquals(0, updates)
                    assertNull(active.thinkingLevel)
                }
                showChoices()
                onNodeWithTag("chat_thinking_option_high").performClick()
                showChoices()
                onNodeWithTag("chat_thinking_option_high").assertIsSelected()
                onNodeWithTag("chat_model_option_family/gpt-5").performClick()
                showChoices()
                onNodeWithTag("chat_model_option_family/gpt-5").assertIsSelected()
                onNodeWithTag("chat_manage_models").performClick()
                runOnIdle {
                    assertTrue(managed)
                    assertEquals(2, updates)
                    val reloaded = checkNotNull(device.readModels().current)
                    assertEquals("other", reloaded.providerId)
                    assertEquals("family/gpt-5", reloaded.name)
                    assertTrue(reloaded.enableCostGuard)
                    assertEquals("high", reloaded.thinkingLevel)
                    busy = true
                }
                selector.assertIsNotEnabled()
            }
        }
    }

    @Test fun aGuardOnADisabledLegacyAccountProtectsTheOtherModelAndItsTranslations() {
        val protected = account(enabled = false)
        val plain = account(id = "other", guard = false)
        val saved = SavedModels(listOf(protected, plain), 1)
        val chosen = checkNotNull(saved.current)
        assertTrue(chosen.enableCostGuard)
        assertTrue(saved.permits(chosen))
        assertTrue(checkNotNull(SubtitlePreferences.initial(saved).translator(saved)).enableCostGuard)
        assertFalse(SavedModels(listOf(plain), 0).permits(chosen))
    }

    @Test fun restoringTheSameAccountDoesNotRevivePendingChatTranslationOrSearch() {
        val initial = SavedModels(listOf(existing), 0)
        val active = checkNotNull(initial.current)
        val preferences = SubtitlePreferences.initial(initial)
        val translation = checkNotNull(preferences.translator(initial))
        val restored = SavedModels(listOf(account(revision = "renewed")), 0)
        assertFalse(restored.permits(active))
        assertFalse(translation.matches(preferences.translator(restored)))
        assertTrue(restored.permits(checkNotNull(restored.current)))
        assertFalse(checkNotNull(restored.current).workerProvider().toString().contains("renewed"))
        val search = active.withPreferences(SearchSnapshot(emptyList(), true, "", true))
        val renewed = SearchSnapshot(emptyList(), true, "", true, "renewed")
        assertFalse(SavedModels(initial.items, 0, emptyList(), renewed).permits(search))
    }

    @Test fun probesRecheckTheEditedServiceAndAnyBorrowedSpeechKey() {
        val initial = SavedModels(listOf(existing), 0)
        val device = EditorDevice(initial)
        val probe = ProbeAuthorization(device, initial, existing, null)
        assertTrue(probe.current())
        device.saved = SavedModels(listOf(account(endpoint = "https://changed.test/v1")), 0)
        assertFalse(probe.current())
        device.saved = SavedModels(listOf(account(enabled = false)), -1)
        assertFalse(probe.current())
        val asr = account(id = "deepseek-asr", key = "", protocol = "deepseek-asr")
        val speech = SavedModels(listOf(asr), 0, listOf(existing))
        device.saved = speech
        val borrowed = ProbeAuthorization(device, speech, asr, RecognitionSnapshot(asr, speech.references))
        assertTrue(borrowed.current())
        device.saved = SavedModels(speech.items, 0, listOf(account(enabled = false)))
        assertFalse(borrowed.current())
    }

    @Test fun pendingTurnsKeepTheirSelectionButLoseRevokedCredentialsAndSearchConsent() {
        val rows = listOf(existing, alternate)
        val previous = checkNotNull(SavedModels(rows, 0).current)
        val changed = SavedModels(listOf(account(name = "deepseek-chat"), alternate), 1, emptyList(), null, "high")
        assertFalse(previous.matches(changed.current))
        assertTrue(changed.permits(previous))
        assertFalse(SavedModels(listOf(alternate), 0).permits(previous))
        assertFalse(SavedModels(listOf(account(enabled = false)), -1).permits(previous))
        assertFalse(SavedModels(listOf(account(key = "rotated")), 0).permits(previous))
        assertFalse(SavedModels(listOf(account(guard = false)), 0).permits(previous))
        assertFalse(SavedModels(listOf(account(endpoint = "https://changed.test/v1")), 0).permits(previous))
        assertFalse(SavedModels(listOf(account(protocol = "anthropic")), 0).permits(previous))
        assertFalse(SavedModels(listOf(account(models = listOf("deepseek-chat"))), 0).permits(previous))
        val enabled = SearchSnapshot(emptyList(), true, "", true)
        val searchTurn = checkNotNull(SavedModels(rows, 1, emptyList(), enabled).current)
        assertFalse(changed.permits(searchTurn))
        assertFalse(SavedModels(rows, 0, emptyList(), SearchSnapshot(emptyList(), true, "", false)).permits(searchTurn))
        assertTrue(SavedModels(rows, 0, emptyList(), enabled).permits(searchTurn))
    }
}
