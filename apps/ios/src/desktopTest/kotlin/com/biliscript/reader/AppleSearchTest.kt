@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.settings.OverviewChatSettingsPanel
import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.biliVerticalScroll
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.function
import java.util.concurrent.Executors
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class AppleSearchTest {
    private val chat = ChatModel("https://service.test/v1", "reader", "chat-only")

    private class SearchDevice : SearchVault {
        private val rows = EditorDevice(SavedModels(emptyList(), -1))
        private var search: SearchSnapshot? = null
        override fun readModels() = SavedModels(rows.saved.items, -1, emptyList(), search)
        override fun previewModel(input: ModelInput) = rows.previewModel(input)
        override fun saveModel(input: ModelInput, updateCostGuard: Boolean, preserveSelection: Boolean) =
            rows.saveModel(input, updateCostGuard, preserveSelection)
        override fun setCostGuard(enabled: Boolean) = error("搜索账户不能修改模型费用保护")
        override fun setModelEnabled(providerId: String, enabled: Boolean) = rows.setModelEnabled(providerId, enabled)
        override fun selectModel(position: Int) = error("没有切换聊天模型")
        override fun selectChatChoice(providerId: String, model: String, thinkingLevel: String?) = error("不能切换聊天模型")
        override fun removeModel(position: Int) = error("没有删除操作")
        override fun updateSearch(enabled: Boolean, activeId: String, allowPaid: Boolean, defaults: List<ModelInput>): Boolean {
            if (defaults.isNotEmpty()) rows.saved = SavedModels(defaults.map { previewModel(it) }, -1)
            search = SearchSnapshot(rows.saved.items, enabled, activeId, allowPaid)
            return true
        }
    }

    @Test fun keylessDefaultsWaitForConsentAndPaidSearchRequiresSeparateApproval() {
        DesktopSession { yield() }.use { host ->
            val device = SearchDevice()
            var updates = 0
            val panel = runBlocking { host.reader.searchPanel(device) { updates++ } }
            assertEquals(setOf("tavily", "firecrawl"), panel.providers.map { it.type }.toSet())
            assertTrue(panel.providers.none { it.requiresKey || it.hasSavedKey })
            assertEquals(0, updates)
            assertTrue(checkNotNull(panel.saved.search).workerConfig().getValue("providers").jsonArray.isEmpty())
            runDesktopComposeUiTest(width = 360, height = 720) {
                setContent {
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        OverviewChatSettingsPanel(
                            panel.settings, panel.providers, panel.presets, panel.actions,
                            {}, {}, {}, {}, {}, {}, {},
                            panel::setEnabled, panel::setActive, panel::setPaid, Modifier.biliVerticalScroll()
                        )
                        SearchConsent(panel)
                    }
                }
                onNodeWithTag("settings_web_search_toggle").performScrollTo().assertIsOff().performClick()
                onNode(hasText("取消") and hasAnyAncestor(isDialog())).performClick()
                onNodeWithTag("settings_web_search_toggle").assertIsOff().performClick()
                onNodeWithTag("confirm-web-search").assertIsDisplayed().performClick()
                onNodeWithTag("settings_allow_paid_search_toggle").performScrollTo().assertIsOff().performClick()
                onNodeWithTag("confirm-paid-search").assertIsDisplayed().performClick()
                onNodeWithTag("settings_allow_paid_search_toggle").assertIsOn()
                onNodeWithTag("settings_active_search_picker").performScrollTo().performClick()
                onNode(hasText("Tavily") and hasAnyAncestor(isDialog())).performClick()
                runOnIdle {
                    val selected = checkNotNull(panel.saved.search)
                    assertEquals(3, updates)
                    assertEquals("tavily", selected.workerConfig().getValue("providers").jsonArray.single().jsonObject.string("type"))
                    assertFalse(chat.matches(chat.withPreferences(selected)))
                }
                onNodeWithTag("settings_web_search_toggle").performScrollTo().performClick()
                runOnIdle {
                    assertFalse(panel.settings.allowPaidSearchProviders)
                    assertFalse(panel.settings.webSearchEnabled)
                    assertEquals(4, updates)
                }
            }
        }
    }

    private class Service(private val account: ChatModel, private val reply: String) : ReaderSource {
        override val model: ChatModel? = null
        override val link: String? = null
        override fun loadSource() = asset("biliscript-core.js")
        var request: NativeRequest? = null
        override var idle = true
        private var body: ByteArray? = null
        override fun bind(js: QuickJs, generationModel: () -> ChatModel) {
            js.function("__httpReserve") { "probe" }
            js.asyncFunction("__httpOpen") { args ->
                check(idle && request == null)
                idle = false
                val options = (args[1] as String).asObject()
                val data = (args[2] as UByteArray).asByteArray().decodeToString()
                check(!options.toString().contains("device-only") && !data.contains("device-only"))
                check(data.asObject().string("query") == "联网搜索测试")
                val url = options.string("url")
                request = checkNotNull(account.searchRequest(url, options.string("method"), options.getValue("headers").jsonObject))
                body = reply.encodeToByteArray()
                buildJsonObject { put("url", url); put("status", 200); putJsonObject("headers") {} }.toString()
            }
            js.asyncFunction("__httpRead") { body?.asUByteArray().also { body = null } }
            js.function("__httpCancel") { idle = true }
        }
    }

    private fun account(type: String, key: String) = ChatModel(
        "https://search.test", "", key, false, "search-$type", "搜索", type, type,
        emptyList(), true, type == "exa"
    )

    private suspend fun checkSearch(type: String, key: String, response: String): NativeRequest {
        val model = account(type, key)
        val source = Service(model, response)
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { thread ->
            val reader = CoreReader(thread, source, ::installPlatform)
            try {
                assertEquals(type, reader.checkProvider(model, ProviderFamily.SEARCH).type)
                val result = reader.evaluateWorker(model.searchProvider(), """
                    return JSON.stringify(await biliscriptCore.settings.testProvider("search", input));
                """).asObject()
                assertTrue(result.getValue("ok").jsonPrimitive.boolean)
                assertTrue(source.idle)
                return checkNotNull(source.request)
            } finally {
                reader.close()
            }
        }
    }

    @Test fun searchAdaptersRetainDistinctRequestPathsAndCredentials() = runBlocking {
        val result = """{"results":[{"url":"https://fixture.test/page","title":"测试","content":"内容","summary":"摘要"}]}"""
        val tavily = checkSearch("tavily", "", result)
        assertEquals("https://search.test/search", tavily.url)
        assertEquals("keyless", tavily.headers["x-tavily-access-mode"])
        assertNull(tavily.headers["Authorization"])
        val exa = checkSearch("exa", "device-only", result)
        assertTrue(exa.headers["x-api-key"] == "device-only")
        assertNull(exa.headers["Authorization"])
        val firecrawl = checkSearch("firecrawl", "device-only",
            """{"data":{"web":[{"url":"https://fixture.test/page","title":"测试","description":"内容"}]}}""")
        assertEquals("https://search.test/v2/search", firecrawl.url)
        assertTrue(firecrawl.headers["Authorization"] == "Bearer device-only")
    }

    @Test fun searchServiceChangesInvalidateOldRequestsAndCannotReuseChatCredentials() {
        val first = account("tavily", "one")
        val second = account("exa", "two")
        val initial = SearchSnapshot(listOf(first, second), true, first.providerId, false)
        val edited = SearchSnapshot(listOf(first, second), true, second.providerId, false)
        val key = buildJsonObject { put("Authorization", "Bearer " + first.credentialRef); put("Cookie", "untrusted") }
        val url = "https://search.test/search"
        assertNull(SearchSnapshot.off.request(chat, url, "POST", key))
        assertFalse(chat.withPreferences(initial).matches(chat.withPreferences(edited)))
        assertTrue(initial.request(chat, url, "POST", key)?.headers == mapOf("Authorization" to "Bearer one"))
        assertNull(edited.request(chat, url, "POST", key))
        assertNull(initial.request(chat, url + "?redirect=1", "POST", key))
        val chatKey = buildJsonObject { put("Authorization", "Bearer " + chat.credentialRef) }
        assertNull(initial.request(chat, url, "POST", chatKey))
        assertNull(initial.request(chat, "$DEEPSEEK_BASE/tools/search", "POST", chatKey))
        val official = chat.withPreferences(initial)
        assertTrue(official.search.workerConfig().toString().contains(first.credentialRef))
        assertFalse(official.search.workerConfig().toString().contains("chat-only"))
    }
}
