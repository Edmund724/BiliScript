package com.biliscript.reader

import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class ProviderCredentialRemovalTest {
    private fun chat(id: String, key: String) = ChatModel(
        "https://shared.test/v1", "model", key, true, id, id, "custom", "openai", listOf("model"), true, true
    )

    private val selected = chat("primary", "first-device-key")
    private val other = chat("second", "second-device-key")
    private val chatRecords = SavedModels(listOf(selected, other), 0)

    private class Edit(records: SavedModels, family: ProviderFamily) {
        val vault = EditorDevice(records, family == ProviderFamily.ASR)
        var applied = false
        var closed = false
    }

    private fun edit(family: ProviderFamily, records: SavedModels, position: Int = 0, check: ComposeUiTest.(Edit) -> Unit) {
        DesktopSession { yield() }.use { host ->
            val catalog = runBlocking { host.reader.readModelCatalog(family) }
            val edit = Edit(records, family)
            runDesktopComposeUiTest(width = 320, height = 640) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        AppleProviderForm(records, position, catalog, edit.vault, host.reader, false,
                            { edit.closed = true }, { edit.applied = true }, { true },
                            { _, _, _ -> error("清除凭据时禁止试连") },
                            family = family, references = records.references, preserveSelection = true)
                    }
                }
                check(edit)
            }
        }
    }

    private fun ComposeUiTest.requestRemoval() {
        onNodeWithTag("model-key").performScrollTo()
        onNodeWithTag("provider_clear_saved_key").performScrollTo().assertIsOff().performClick().assertIsOn()
        onNodeWithTag("model-key").performScrollTo().assertIsNotEnabled()
        onNodeWithTag("provider_test_button").performScrollTo().assertIsNotEnabled()
        onNodeWithTag("provider_save_button").assertIsEnabled().performClick()
        onNodeWithTag("provider_confirm_clear_key").assertIsDisplayed()
    }

    @Test fun onlyExplicitConfirmationClearsOneOfTwoAccountsAtTheSameEndpoint() {
        edit(ProviderFamily.AI, chatRecords, 1) { edit ->
            onNodeWithTag("model-key").performScrollTo().performTextInput("unsaved-replacement")
            requestRemoval()
            onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
            runOnIdle {
                assertFalse(edit.applied)
                assertTrue(other.sameService(edit.vault.saved.items[1]))
            }
            requestRemoval()
            onNodeWithTag("provider_confirm_clear_key").performClick()
            waitUntil(timeoutMillis = 10_000) { edit.applied }
            runOnIdle {
                val saved = edit.vault.saved
                assertTrue(selected.sameService(saved.current))
                assertEquals(2, saved.items.size)
                assertTrue(saved.items.last().apiKey.isEmpty())
                assertFalse(saved.items.last().enabled)
                assertTrue(saved.enableCostGuard)
            }
        }
    }

    @Test fun changingTheEndpointOrProtocolCancelsRemovalAndLeavingTheSwitchOffKeepsTheSavedKey() {
        edit(ProviderFamily.AI, chatRecords) { edit ->
            val toggle = onNodeWithTag("provider_clear_saved_key")
            toggle.performScrollTo().performClick()
            val endpoint = onNodeWithTag("provider_field_base_url")
            endpoint.performScrollTo().performTextReplacement("https://other.test")
            toggle.assertDoesNotExist()
            onNodeWithTag("provider_save_button").assertIsNotEnabled()
            endpoint.performTextReplacement(selected.baseUrl)
            toggle.performScrollTo().assertIsOff().performClick()
            val protocol = onNodeWithTag("provider_ai_protocol_picker")
            protocol.performScrollTo().performClick()
            onNodeWithText("OpenAI Responses").performClick()
            toggle.assertDoesNotExist()
            onNodeWithTag("provider_save_button").assertIsNotEnabled()
            protocol.performClick()
            onNodeWithText("OpenAI Chat Completions").performClick()
            toggle.performScrollTo().assertIsOff().performClick().performClick().assertIsOff()
            onNodeWithTag("provider_save_button").performClick()
            waitUntil(timeoutMillis = 10_000) { edit.applied }
            runOnIdle { assertTrue(selected.sameService(edit.vault.saved.current)) }
        }
    }

    @Test fun discardingAClearRequestLeavesTheRecognitionCredentialIntact() {
        val voice = ChatModel("https://speech.test/v1", "whisper-1", "voice-key", false, "voice",
            "转写", "custom", "openai-transcriptions", listOf("whisper-1"), true, true)
        edit(ProviderFamily.ASR, SavedModels(listOf(voice), 0)) { edit ->
            onNodeWithTag("provider_clear_saved_key").performScrollTo().performClick()
            onNodeWithTag("provider_editor_back").performClick()
            onNodeWithText("放弃修改").performClick()
            runOnIdle {
                assertTrue(edit.closed)
                assertFalse(edit.applied)
                assertTrue(voice.sameService(edit.vault.saved.current))
            }
        }
    }

    private fun rejectChangedAccount(updated: SavedModels) {
        edit(ProviderFamily.AI, chatRecords, 1) { edit ->
            requestRemoval()
            runOnIdle { edit.vault.saved = updated }
            onNodeWithTag("provider_confirm_clear_key").performClick()
            waitUntil(timeoutMillis = 10_000) {
                onAllNodesWithText("模型设置已更改", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            runOnIdle {
                assertFalse(edit.applied)
                assertSame(updated, edit.vault.saved)
            }
        }
    }

    @Test fun aNewCredentialOrReorderedServiceInvalidatesTheOpenConfirmation() {
        rejectChangedAccount(SavedModels(listOf(selected, chat("second", "renewed")), 0))
        rejectChangedAccount(SavedModels(listOf(other, selected), 1))
    }

    @Test fun clearingTencentDropsAllThreeFieldsAndDisablesOnlyThatService() {
        val tencent = ChatModel(TENCENT_STANDARD, "16k_zh",
            """{"secretId":"DeviceId","secretKey":"device-secret","appId":"987654321"}""", false,
            "voice", "腾讯云", "tencent-asr", "tencent-asr", listOf("16k_zh"), true, true)
        edit(ProviderFamily.ASR, SavedModels(listOf(tencent), 0, listOf(selected))) { edit ->
            requestRemoval()
            onNode(hasText("AppID", substring = true) and hasAnyAncestor(isDialog())).assertIsDisplayed()
            onNodeWithTag("provider_confirm_clear_key").performClick()
            waitUntil(timeoutMillis = 10_000) { edit.applied }
            runOnIdle {
                val record = edit.vault.saved
                assertNull(record.current)
                assertFalse(record.items.single().enabled)
                assertTrue(record.items.single().apiKey.isEmpty())
                assertTrue(selected.sameService(record.references.single()))
            }
        }
    }

    @Test fun clearingTheSelectedCustomSearchKeyRequiresConfirmationAndDisablesTheAccount() {
        val custom = ChatModel("https://search.test", "", "search-key", false, "search", "自定义搜索",
            "custom", "exa", emptyList(), true, true)
        val search = SearchSnapshot(listOf(custom), true, custom.providerId, true)
        edit(ProviderFamily.SEARCH, SavedModels(search.items, 0, emptyList(), search)) { edit ->
            requestRemoval()
            onNodeWithText("关闭联网搜索", substring = true).assertIsDisplayed()
            onNodeWithTag("provider_confirm_clear_key").performClick()
            waitUntil(timeoutMillis = 10_000) { edit.applied }
            runOnIdle {
                val row = edit.vault.saved.items.single()
                assertTrue(row.apiKey.isEmpty())
                assertFalse(row.enabled)
            }
        }
    }

    @Test fun optionalSearchKeysAreRemovedWithoutDisablingTheKeylessProvider() {
        val service = ChatModel("https://api.tavily.com", "", "search-key", false, "web", "Tavily",
            "tavily", "tavily", emptyList(), true, false)
        edit(ProviderFamily.SEARCH, SavedModels(listOf(service), 0)) { edit ->
            requestRemoval()
            onNode(hasText("免密钥", substring = true) and hasAnyAncestor(isDialog())).assertIsDisplayed()
            onNodeWithTag("provider_confirm_clear_key").performClick()
            waitUntil(timeoutMillis = 10_000) { edit.applied }
            runOnIdle {
                val row = edit.vault.saved.items.single()
                assertTrue(row.apiKey.isEmpty())
                assertTrue(row.enabled)
            }
        }
    }
}
