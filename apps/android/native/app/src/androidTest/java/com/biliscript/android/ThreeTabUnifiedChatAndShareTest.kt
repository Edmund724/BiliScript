package com.biliscript.android

import android.app.Activity
import android.app.Instrumentation
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.PatternMatcher
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.auth.BiliCredentials
import com.biliscript.android.export.pinVideoTarget
import com.biliscript.android.export.videoTargets
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.GENERAL_CHAT_CONTEXT_KEY
import com.biliscript.android.model.GENERAL_MAIN_STREAM_ID
import com.biliscript.mobile.widgets.TAG_WIDGET_QUIZ_RESET
import com.biliscript.mobile.widgets.TAG_WIDGET_QUIZ_SCORE
import com.biliscript.mobile.widgets.TAG_WIDGET_QUIZ_SUBMIT_PREFIX
import com.biliscript.mobile.widgets.quizOptionTag
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.mobile.chat.formatAttachmentByteSize
import com.biliscript.mobile.me.MeTabContent
import com.biliscript.android.ui.navigation.AppNavHost
import com.biliscript.android.ui.navigation.MainLaunchRequest
import com.biliscript.android.ui.navigation.ProviderEditorRoute
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.android.ui.reader.ReaderWorkspaceScreen
import com.biliscript.android.ui.settings.ProviderEditorScreen
import com.biliscript.android.ui.share.CompanionSheetDetent
import com.biliscript.android.ui.share.DraggableCompanionSheet
import com.biliscript.android.ui.share.SummaryDelivery
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okio.Pipe
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.Proxy
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class ThreeTabUnifiedChatAndShareTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val chatCases by lazy {
        InstrumentationRegistry.getInstrumentation().context.assets.open("chat.json")
            .bufferedReader().use { JSONObject(it.readText()) }
    }

    private fun chatProvider(field: String): ProviderInput {
        val item = chatCases.getJSONObject(field)
        return ProviderInput(
            id = item.getString("id"), name = item.getString("name"), baseUrl = "https://sample.test/v1",
            models = listOf(item.getString("model"))
        )
    }

    @Test
    fun attachmentSizesMatchExtensionAtRoundingBoundaries() {
        val sizes = chatCases.getJSONObject("attachmentSizes")
        val bytes = sizes.keys().asSequence().toList()
        assertEquals(bytes.map(sizes::getString), bytes.map { formatAttachmentByteSize(it.toLong()) })
    }

    @Test
    fun quizProgressSurvivesReopeningUntilResetOrConversationDeletion() {
        withIsolatedStore { store, _ ->
            val clip = GENERAL_CHAT_CONTEXT_KEY
            val id = GENERAL_MAIN_STREAM_ID
            val source = """```biliscript-quiz
                |{"questions":[
                |{"type":"single","question":"一加一","options":["一","二"],"answer":[1]},
                |{"type":"multi","question":"选偶数","options":["二","三","四"],"answer":[0,2]}]}
                |```""".trimMargin()
            val record = ChatConversationRecord(
                id, "自测", clip, "", "", 1L, 2L, listOf(
                    ChatMessageRecord("q1", "user", "算术自测"),
                    ChatMessageRecord("a1", "assistant", source)
                )
            ).toJson()
            runBlocking { store.saveConversation(record).getOrThrow() }
            val mount = mutableStateOf(0)
            composeRule.setContent {
                key(mount.value) {
                    BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                        AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                    }
                }
            }
            fun openChat() {
                composeRule.onNodeWithTag("main_tab_chat").performClick()
                composeRule.waitUntil(10_000) {
                    composeRule.onAllNodesWithTag(quizOptionTag(1, 2)).fetchSemanticsNodes().isNotEmpty()
                }
            }
            openChat()
            composeRule.onNodeWithTag(quizOptionTag(0, 1)).performScrollTo().performClick()
            composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}0").performScrollTo().performClick()
            composeRule.onNodeWithTag(quizOptionTag(1, 2)).performScrollTo().performClick()

            composeRule.runOnIdle { mount.value++ }
            openChat()
            composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).assertTextContains("得分 1 / 2", substring = true)
            composeRule.onNodeWithTag(quizOptionTag(1, 2)).assertIsSelected()
            composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}1").assertIsEnabled()
            val saved = runBlocking { store.loadConversation(id, clip).getOrThrow()!! }
            assertEquals(record.getLong("updatedAt"), saved.getLong("updatedAt"))
            assertEquals(record.getJSONArray("messages").toString(), saved.getJSONArray("messages").toString())

            composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_RESET).performScrollTo().performClick()
            composeRule.runOnIdle { mount.value++ }
            openChat()
            composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_RESET).assertDoesNotExist()
            composeRule.onNodeWithTag(quizOptionTag(0, 1)).assertIsNotSelected()
            composeRule.onNodeWithTag(quizOptionTag(1, 2)).performScrollTo().performClick()
            composeRule.runOnIdle { mount.value++ }
            openChat()
            composeRule.onNodeWithTag(quizOptionTag(1, 2)).assertIsSelected()
            runBlocking {
                store.deleteConversation(id, clip).getOrThrow()
                store.saveConversation(record).getOrThrow()
            }
            composeRule.runOnIdle { mount.value++ }
            openChat()
            composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_RESET).assertDoesNotExist()
        }
    }

    @Test
    fun manualCompactionKeepsDraftAndReloadsSummary() {
        val server = CompactionServer()
        withIsolatedStore(server.client) { store, host ->
            val original = "控制台报文".repeat(200)
            val opened = runBlocking {
                host.configureAi()
                assertTrue(store.refreshSettings().isSuccess)
                store.openVideo("BV1mAam6tEL8").getOrThrow()
            }
            val record = compactionRecord(opened.clipKey, original)
            val before = runBlocking {
                store.saveConversation(record).getOrThrow()
                store.loadConversation(record.getString("id"), opened.clipKey).getOrThrow()!!.getJSONArray("messages")
            }
            assertEquals("video:conv-1", before.getJSONObject(0).getString("segmentId"))
            val launch = MainLaunchRequest(
                requestId = 1, input = opened.clip.url, clipKey = opened.clipKey,
                conversationId = record.getString("id"), skipAutoOverview = true
            )
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = launch, onLaunchRequestConsumed = {})
                }
            }
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithText("周五返航", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("接着回答")
            Espresso.closeSoftKeyboard()
            composeRule.onNodeWithTag("chat_tools_button").performClick()
            composeRule.waitUntil(10_000) {
                composeRule.onAllNodes(hasTestTag("chat_compact_button") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("chat_compact_button").assertIsDisplayed().performTouchInput { click() }
            composeRule.waitUntil(15_000) {
                server.summaries.isNotEmpty() && composeRule.onAllNodesWithTag("chat_compacting").fetchSemanticsNodes().isEmpty()
            }
            val saved = runBlocking { store.loadConversation(launch.conversationId, opened.clipKey).getOrThrow()!! }
            assertEquals(2L, saved.getLong("updatedAt"))
            assertEquals(before.toString(), saved.getJSONArray("messages").toString())
            assertEquals(2, saved.getJSONObject("summaryAnchor").getInt("coveredMessageCount"))
            assertTrue(server.summaries.single().contains(original))
            assertTrue(server.requests.isEmpty())
            composeRule.onNodeWithTag("reader_chat_input").assertTextContains("接着回答")
            composeRule.onNodeWithTag("reader_chat_send").performClick()
            awaitReply("根据记录回答")
            assertTrue(server.requests.single().contains("归档结论：轨道周期九十分钟"))
            assertTrue(server.requests.single().contains("周五返航"))
            assertFalse(server.requests.single().contains(original))
        }
    }

    @Test
    fun missingDefaultKeyKeepsDraftUntilAnotherModelIsChosen() {
        withIsolatedStore { store, _ ->
            val primary = chatProvider("defaultProvider")
            val other = chatProvider("otherProvider").copy(apiKey = UUID.randomUUID().toString())
            runBlocking {
                val providers = store.saveProviders(ProviderFamily.AI, listOf(primary, other)).getOrThrow()
                assertEquals(listOf(other.id), providers.filter { it.hasSavedKey }.map { it.id })
                store.updateSettings(JSONObject().put("defaultModel", primary.id)).getOrThrow()
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store = store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("保留草稿")
            composeRule.onNodeWithTag("reader_chat_send").performClick()
            composeRule.onNodeWithTag("reader_chat_input").assertTextContains("保留草稿")
            composeRule.onNodeWithText("平台甲未配置密钥，请补充密钥或手动选择其他模型。").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_model_option_${other.models.single()}").performClick()
            composeRule.onNodeWithTag("chat_model_selector").assertTextContains(other.models.single())
            composeRule.onNodeWithTag("chat_error_banner").assertDoesNotExist()
            composeRule.onNodeWithText("还没有配置 AI 平台").assertDoesNotExist()
            assertEquals(other.id, store.settings.value.defaultModel)
            assertEquals(other.models.single(), store.settings.value.defaultAiModel)
        }
    }

    private fun withIsolatedStore(
        httpClient: OkHttpClient? = null,
        block: (ReaderStore, ReaderHost) -> Unit
    ) {
        val database = "three-tab-test-${UUID.randomUUID()}.db"
        val isolated = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) =
                context.getSharedPreferences(database, mode)
        }
        val prefs = UiBootstrapPrefs(isolated)
        val host = if (httpClient != null) {
            ReaderHost(context, NativeStorage(context, database), NativeHttp(httpClient))
        } else {
            ReaderHost(context, NativeStorage(context, database))
        }
        val store = ReaderStore(context, host, prefs)
        try {
            block(store, host)
            composeRule.waitForIdle()
        } finally {
            store.close()
            runBlocking { host.close() }
            context.deleteSharedPreferences(database)
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    private class ArticleServer {
        val prompts = CopyOnWriteArrayList<String>()
        val unexpected = CopyOnWriteArrayList<String>()
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val data = when (path) {
                "/article" -> return@addInterceptor request.reply(
                    302, headers = arrayOf("Location", "https://t.bilibili.com/112233445566778899")
                )
                "/x/frontend/finger/spi" -> """{"b_3":"fixture3","b_4":"fixture4"}"""
                "/x/polymer/web-dynamic/v1/opus/detail" -> """
                    {"item":{"basic":{"comment_id_str":"112233445566778899","comment_type":17},
                    "modules":[{"module_author":{"name":"天文观察员"}},
                    {"module_dynamic":{"desc":{"text":"星轨照片曝光三小时"}}}]}}
                """
                "/x/v2/reply/main" -> """{"replies":[{"rpid":1,"like":28,"content":{"message":"补充观测地点"}}]}"""
                "/x/v2/reply/reply" -> """{"replies":[]}"""
                "/v1/chat/completions" -> {
                    prompts.add(okio.Buffer().also { checkNotNull(request.body).writeTo(it) }.readUtf8())
                    val stream = sse("图文回答第${prompts.size}轮") + CHAT_DONE
                    return@addInterceptor request.reply(200, stream.toByteArray(), "Content-Type", "text/event-stream")
                }
                else -> {
                    unexpected.add(path)
                    return@addInterceptor request.reply(404)
                }
            }
            request.reply(200, """{"code":0,"data":$data}""".toByteArray())
        }.build()
    }

    @Test
    fun articleShortLinkStaysLocalUntilSendAndFollowUpKeepsTheArticle() {
        val server = ArticleServer()
        withIsolatedStore(server.client) { store, host ->
            runBlocking {
                host.configureAi()
                store.refreshSettings().getOrThrow()
                store.setVideoOpening(VideoOpening(VideoOpenMode.COPY))
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("未发出的普通对话")
            Espresso.closeSoftKeyboard()
            composeRule.onNodeWithTag("main_tab_companion").performClick()
            composeRule.onNodeWithTag("home_video_input").performTextInput("【星轨】 https://b23.tv/article")
            composeRule.onNodeWithTag("home_open_button").performClick()
            composeRule.waitUntil(15_000) {
                composeRule.onAllNodesWithText("星轨照片曝光三小时").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("准备总结").performClick()
            composeRule.onNodeWithTag("reader_chat_input").assertTextContains("请总结这篇图文", substring = true)
            assertTrue(server.prompts.isEmpty())
            composeRule.onNodeWithTag("reader_chat_send").performClick()
            awaitReply("图文回答第1轮")
            assertTrue(server.prompts.single().contains("星轨照片曝光三小时"))
            assertTrue(server.prompts.single().contains("补充观测地点"))
            composeRule.onNodeWithContentDescription("返回").performClick()
            composeRule.onNodeWithText("提问").performClick()
            ask("曝光了多久？")
            awaitReply("图文回答第2轮")
            assertTrue(server.prompts[1].contains("星轨照片曝光三小时"))
            assertTrue(server.prompts[1].contains("图文回答第1轮"))
            assertTrue(server.prompts[1].contains("曝光了多久？"))
            assertTrue(server.unexpected.isEmpty())
            assertNull(host.state.value)
            assertTrue(runBlocking { store.refreshHistory().getOrThrow() }.isEmpty())
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            composeRule.onNodeWithTag("reader_chat_input").assertTextContains("未发出的普通对话")
        }
    }

    private fun withTranscriptionChat(block: (AsrServer, List<String>, ReaderHost) -> Unit) {
        val server = AsrServer()
        val requests = CopyOnWriteArrayList<String>()
        val client = server.client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                requests.add(okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8())
                val data = sse("回答第${requests.size}问") + CHAT_DONE
                request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
            }
        }.build()
        withIsolatedStore(client) { store, host ->
            runBlocking {
                host.configureAi()
                host.configureAsr()
                assertTrue(store.refreshSettings().isSuccess)
                store.setVideoOpening(VideoOpening(VideoOpenMode.READER))
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            block(server, requests, host)
        }
    }

    @Test
    fun generalChatResumesWithTranscriptAndReusesItInANewConversation() = withTranscriptionChat { server, requests, host ->
        ask("【长音轨-哔哩哔哩】 https://www.bilibili.com/video/BV1mAam6tEL8 具体计划是什么？")
        awaitReply("回答第1问")
        assertTrue(requests.single().contains("具体计划是什么？"))
        assertTrue(requests.single().contains("语音片段 1"))
        assertNull(host.state.value)
        composeRule.onNodeWithTag("unified_chat_new_button").performClick()
        ask("请再总结 BV1mAam6tEL8")
        awaitReply("回答第2问")
        assertTrue(requests[1].contains("语音片段 1"))
        assertEquals(1, server.playRequests.get())
        assertEquals(1, server.uploads.size)
    }

    @Test
    fun generalDrawerSearchesFullTurnsAndContinuesOnlyTheChosenSegment() = withTranscriptionChat { _, requests, _ ->
        ask("讨论木星")
        awaitReply("回答第1问")
        composeRule.onNodeWithTag("unified_chat_new_button").performClick()
        composeRule.onNodeWithTag("chat_empty_general").assertIsDisplayed()
        composeRule.onNodeWithText("回答第1问").assertDoesNotExist()
        ask("整理食谱")
        awaitReply("回答第2问")
        composeRule.onNodeWithTag("unified_chat_top_title").assertTextContains("整理食谱")
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithText("今天").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("回答第1问")
        Espresso.closeSoftKeyboard()
        val inDrawer = hasAnyAncestor(hasTestTag("unified_chat_drawer_list"))
        composeRule.onNode(hasText("整理食谱") and inDrawer).assertDoesNotExist()
        composeRule.onNode(hasText("讨论木星") and inDrawer).performClick()
        composeRule.onNodeWithTag("unified_chat_top_title").assertTextContains("讨论木星")
        composeRule.onNodeWithText("回答第2问").assertDoesNotExist()
        ask("继续解释")
        awaitReply("回答第3问")
        assertTrue(requests.last().contains("讨论木星"))
        assertFalse(requests.last().contains("整理食谱"))
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithContentDescription("删除对话：讨论木星").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithContentDescription("删除对话：讨论木星").fetchSemanticsNodes().isEmpty()
        }
        composeRule.onNode(hasText("整理食谱") and inDrawer).assertIsDisplayed()
        composeRule.onNodeWithTag("drawer_new_conversation").performClick()
        composeRule.onNodeWithTag("chat_empty_general").assertIsDisplayed()
    }

    @Test
    fun videoChatTranscribesTheLinkedVideoWithoutUploadingTheCurrentOne() = withTranscriptionChat { server, requests, host ->
        server.resumeOpen.countDown()
        composeRule.onNodeWithTag("main_tab_companion").performClick()
        composeRule.onNodeWithTag("home_video_input")
            .performTextInput("【下一段-哔哩哔哩】 https://www.bilibili.com/video/BV1mAam6tEL9")
        composeRule.onNodeWithTag("home_open_button").performClick()
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithTag("reader_chat_input").fetchSemanticsNodes().isNotEmpty()
        }
        ask("请总结 BV1mAam6tEL8")
        awaitReply("回答第1问")
        assertTrue(requests.single().contains("长音轨"))
        assertTrue(requests.single().contains("语音片段 1"))
        assertEquals(1, server.playRequests.get())
        assertEquals(1, server.uploads.size)
        assertEquals("bilibili|BV1mAam6tEL9|102", host.state.value?.clipKey)
        assertTrue(checkNotNull(host.state.value?.snapshotModel).clip.subtitleBody.isEmpty())
    }

    @Test
    fun generalChatReadsNativeSubtitlesWithoutDownloadingAudio() = withTranscriptionChat { server, requests, _ ->
        server.subtitleData = """{"subtitle":{"subtitles":[{"id_str":"11","lan":"zh-CN","lan_doc":"中文","subtitle_url":"//aisubtitle.hdslb.com/zh"}]}}"""
        ask("请总结 BV1mAam6tEL8")
        awaitReply("回答第1问")
        assertTrue(requests.single().contains("原生字幕（轨道"))
        assertEquals(0, server.playRequests.get())
        assertTrue(server.uploads.isEmpty())
    }

    @Test
    fun taskListCancelsChatAndItsLinkedTranscription() = withTranscriptionChat { server, requests, host ->
        server.pauseHost = "upos-b.bilivideo.com"
        ask("请总结 BV1mAam6tEL8")
        val download = runBlocking { withTimeout(15_000) { server.paused.await() } }
        composeRule.onNodeWithTag("main_tab_companion").performClick()
        composeRule.onNodeWithTag("open_tasks").performClick()
        composeRule.onNodeWithText("语音转写", substring = true).assertIsDisplayed()
        val chat = host.tasks.value.single { it.kind == "chat" }
        composeRule.onNodeWithTag("task_cancel_${chat.requestId}").performClick()
        composeRule.waitUntil(15_000) {
            download.isCanceled() && composeRule.onAllNodesWithText("已取消").fetchSemanticsNodes().size == 2
        }
        assertTrue(requests.isEmpty())
        assertTrue(server.uploads.isEmpty())
    }

    @Test
    fun stoppingChatCancelsItsAudioDownload() = withTranscriptionChat { server, requests, host ->
        server.pauseHost = "upos-b.bilivideo.com"
        ask("请总结 BV1mAam6tEL8")
        val download = runBlocking { withTimeout(15_000) { server.paused.await() } }
        composeRule.onNodeWithContentDescription("停止生成").performClick()
        composeRule.waitUntil(15_000) {
            download.isCanceled() && host.activeTask(GENERAL_CHAT_CONTEXT_KEY) == null
        }
        assertTrue(requests.isEmpty())
        assertTrue(server.uploads.isEmpty())
    }

    private fun withSpeakingChat(block: (Pipe, List<String>) -> Unit) {
        val first = Pipe(4096)
        val spoken = CopyOnWriteArrayList<String>()
        val answers = ArrayDeque(listOf("第二条回答", "第三条回答"))
        val sampleRate = 8000
        val dataBytes = sampleRate * 2 * 30
        val silence = java.nio.ByteBuffer.allocate(44 + dataBytes).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + dataBytes).put("WAVEfmt ".toByteArray()).putInt(16)
            .putShort(1).putShort(1).putInt(sampleRate).putInt(sampleRate * 2).putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(dataBytes).array()
        var firstRequest = true
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            when (request.url.host) {
                "speech.test" -> {
                    val body = okio.Buffer().also { checkNotNull(request.body).writeTo(it) }
                    spoken.add(JSONObject(body.readUtf8()).getString("input"))
                    request.reply(200, silence, "Content-Type", "audio/wav")
                }
                "service.test" -> if (firstRequest) {
                    firstRequest = false
                    first.chatStream(request)
                } else {
                    val data = sse(answers.removeFirst()) + CHAT_DONE
                    request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
                }
                else -> error("意外的网络请求")
            }
        }.eventListener(object : okhttp3.EventListener() {
            override fun canceled(call: okhttp3.Call) {
                if (call.request().url.host == "service.test") first.cancel()
            }
        }).build()
        withIsolatedStore(client) { store, host ->
            runBlocking {
                host.configureAi()
                val provider = JSONObject("""
                    {"kind":"openai","name":"朗读测试","baseUrl":"https://speech.test/v1/audio/speech","model":"tts","voice":"test"}
                """.trimIndent())
                val settings = host.dispatch("speechSettings", JSONArray().put(JSONObject().put("provider", provider)))
                val id = JSONObject(settings).getJSONArray("providers").getJSONObject(0).getString("id")
                host.dispatch("speechSettings", JSONArray().put(JSONObject().put("activeId", id)))
                store.refreshSettings().getOrThrow()
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            try {
                composeRule.onNodeWithTag("main_tab_chat").performClick()
                block(first, spoken)
            } finally {
                first.cancel()
                composeRule.runOnUiThread { if (ChatSpeech.autoReadEnabled) ChatSpeech.toggleAutoRead() }
            }
        }
    }

    private fun ask(question: String) {
        val input = composeRule.onNodeWithTag("reader_chat_input")
        input.performTextInput(question)
        Espresso.closeSoftKeyboard()
        input.assertTextContains(question)
        composeRule.onNodeWithContentDescription("发送提问").assertIsEnabled().assertIsDisplayed().performTouchInput { click() }
        composeRule.onNodeWithTag("chat_error_banner").assertDoesNotExist()
        input.assertTextContains("")
    }

    private fun startStreaming(question: String) {
        ask(question)
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithText("部分回答", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun awaitReply(text: String) {
        composeRule.waitUntil(15_000) {
            composeRule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() &&
                composeRule.onAllNodesWithContentDescription("停止生成").fetchSemanticsNodes().isEmpty()
        }
    }

    @Test
    fun generalTopicsRunInParallelAndReturnToTheirOwnReplyAndDraft() = withSpeakingChat { first, _ ->
        startStreaming("第一段未完成")
        val input = composeRule.onNodeWithTag("reader_chat_input")
        input.performTextInput("第一段的草稿")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithTag("unified_chat_new_button").performClick()
        input.assertTextContains("")
        ask("第二段先完成")
        awaitReply("第二条回答")
        composeRule.onNodeWithText("部分回答").assertDoesNotExist()
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithText("第一段未完成").performClick()
        input.assertTextContains("第一段的草稿")
        composeRule.onNodeWithContentDescription("停止生成").assertExists()
        first.sink.buffer().use { it.writeUtf8(sse("接续完成") + CHAT_DONE) }
        awaitReply("部分回答接续完成")
        composeRule.onNodeWithText("第二条回答").assertDoesNotExist()
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithText("第二段先完成").performClick()
        awaitReply("第二条回答")
        input.assertTextContains("")
    }

    @Test
    fun pausedFollowUpsAndDraftsStayWithTheirGeneralSegment() = withSpeakingChat { _, _ ->
        startStreaming("原话题")
        val input = composeRule.onNodeWithTag("reader_chat_input")
        input.performTextInput("稍后追问")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithContentDescription("排队").performClick()
        composeRule.onNodeWithTag("chat_follow_ups").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("停止生成").performClick()
        awaitReply("已停止生成")
        input.performTextInput("保留到原话题")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithTag("unified_chat_new_button").performClick()
        input.assertTextContains("")
        composeRule.onNodeWithTag("chat_follow_ups").assertDoesNotExist()
        ask("另一个话题")
        awaitReply("第二条回答")
        ask("/new")
        composeRule.onNodeWithTag("chat_empty_general").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithText("原话题").performClick()
        input.assertTextContains("保留到原话题")
        composeRule.onNodeWithText("稍后追问").assertIsDisplayed()
        composeRule.onNodeWithText("继续发送").performClick()
        awaitReply("第三条回答")
        composeRule.onNodeWithText("第二条回答").assertDoesNotExist()
        input.assertTextContains("保留到原话题")
    }

    @Test
    fun autoReadStartsAtCompletionAndSwitchesToTheLatestReply() = withSpeakingChat { first, spoken ->
        val toggle = composeRule.onNodeWithTag("chat_auto_read")
        val speaker = toggle.assertWidthIsAtLeast(44.dp).getUnclippedBoundsInRoot()
        val newChat = composeRule.onNodeWithTag("unified_chat_new_button").getUnclippedBoundsInRoot()
        val history = composeRule.onNodeWithTag("unified_chat_drawer_button").getUnclippedBoundsInRoot()
        val title = composeRule.onNodeWithTag("unified_chat_top_title").getUnclippedBoundsInRoot()
        assertTrue(history.right <= title.left && title.right <= newChat.left && newChat.right <= speaker.left)
        startStreaming("第一问")
        composeRule.onNodeWithContentDescription("开启自动朗读").performTouchInput { click() }
        val hint = composeRule.onNodeWithText("自动朗读已开启").assertIsDisplayed().getUnclippedBoundsInRoot()
        val screen = composeRule.onNodeWithTag("unified_chat_screen").getUnclippedBoundsInRoot()
        assertEquals((screen.right - hint.right).value, (hint.left - screen.left).value, 1f)
        assertEquals((screen.bottom - hint.bottom).value, (hint.top - screen.top).value, 1f)
        assertTrue(spoken.isEmpty())
        first.sink.buffer().use { it.writeUtf8(sse("已完成。[3]") + CHAT_DONE) }
        composeRule.waitUntil(15_000) { spoken.isNotEmpty() }
        assertEquals(listOf("部分回答已完成。"), spoken)
        ask("第二问")
        composeRule.waitUntil(15_000) { spoken.size >= 2 }
        assertEquals(listOf("部分回答已完成。", "第二条回答"), spoken)
        composeRule.onNodeWithContentDescription("停止朗读").performScrollTo().assertIsDisplayed().performTouchInput { click() }
        composeRule.onNodeWithContentDescription("停止朗读").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("关闭自动朗读").assertIsDisplayed()
        ask("第三问")
        composeRule.waitUntil(15_000) { spoken.size >= 3 }
        composeRule.onNodeWithContentDescription("停止朗读").assertExists()
        toggle.performTouchInput { click() }
        composeRule.onNodeWithText("自动朗读已关闭").assertIsDisplayed()
        composeRule.onNodeWithText("自动朗读已开启").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("停止朗读").assertDoesNotExist()
        composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("自动朗读已关闭").fetchSemanticsNodes().isEmpty() }
    }

    @Test
    fun enablingAutoReadDoesNotSendAnExistingReplyToTheSpeechPlatform() = withSpeakingChat { first, spoken ->
        startStreaming("保持静音")
        first.sink.buffer().use { it.writeUtf8(CHAT_DONE) }
        awaitReply("部分回答")
        composeRule.onNodeWithContentDescription("开启自动朗读").performTouchInput { click() }
        composeRule.onNodeWithText("自动朗读已开启").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("朗读回答").assertExists()
        assertTrue(spoken.isEmpty())
        ask("只读这一条")
        composeRule.waitUntil(15_000) { spoken.isNotEmpty() }
        assertEquals(listOf("第二条回答"), spoken)
    }

    @Test
    fun autoReadSkipsCancelledRepliesAndRespectsManualPlayback() = withSpeakingChat { _, spoken ->
        val toggle = composeRule.onNodeWithTag("chat_auto_read")
        toggle.performClick()
        startStreaming("取消这次生成")
        composeRule.onNodeWithContentDescription("停止生成").performClick()
        awaitReply("已停止生成")
        assertTrue(spoken.isEmpty())
        composeRule.onNodeWithContentDescription("朗读回答").performScrollTo().assertIsDisplayed().performTouchInput { click() }
        composeRule.onNodeWithContentDescription("停止朗读").assertExists()
        composeRule.waitUntil(15_000) { spoken.isNotEmpty() }
        toggle.performClick()
        composeRule.onNodeWithContentDescription("停止朗读").assertExists()
        toggle.performClick()
        ask("手动播放期间提问")
        awaitReply("第二条回答")
        assertEquals(listOf("部分回答"), spoken)
        composeRule.onNodeWithTag("unified_chat_new_button").performClick()
        composeRule.onNodeWithText("第二条回答", substring = true).assertDoesNotExist()
        composeRule.onNodeWithTag("chat_empty_general").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("关闭自动朗读").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("停止朗读").assertDoesNotExist()
        ask("新对话")
        awaitReply("第三条回答")
        composeRule.onNodeWithTag("chat_segment_divider").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("停止朗读").assertExists()
        composeRule.waitUntil(15_000) { spoken.size >= 2 }
        assertEquals(listOf("部分回答", "第三条回答"), spoken)
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) { composeRule.onAllNodesWithTag("main_tab_companion").fetchSemanticsNodes().isNotEmpty() }
        composeRule.onNodeWithTag("main_tab_companion").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("unified_chat_screen").assertDoesNotExist()
        composeRule.onNodeWithTag("main_tab_chat").performClick()
        awaitReply("第三条回答")
        composeRule.onNodeWithContentDescription("停止朗读").assertDoesNotExist()
        assertEquals(2, spoken.size)
    }

    @Test
    fun favoritesRestoreFolderAndSearchAfterOpeningVideoAndResetOnBack() {
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                val data = when (request.url.encodedPath) {
                    "/x/web-interface/nav" -> """{"isLogin":true,"mid":5566,"uname":"测试"}"""
                    "/x/v3/fav/folder/created/list-all" -> """{"list":[{"id":42,"title":"技术","media_count":1}]}"""
                    "/x/v3/fav/folder/collected/list" -> """{"list":[]}"""
                    "/x/v3/fav/resource/list" -> {
                        val keyword = request.url.queryParameter("keyword").orEmpty()
                        """{"medias":[{"bvid":"BV1mAam6tEL8","title":"${keyword}演示"}],"has_more":false}"""
                    }
                    else -> return@add chain.proceed(request)
                }
                request.reply(200, """{"code":0,"data":$data}""".toByteArray())
            }
        }.build()
        withIsolatedStore(client) { store, _ ->
            store.authManager.credentialStore.save(BiliCredentials("fixture", "fixture", "5566"))
            store.setVideoOpening(VideoOpening(VideoOpenMode.READER))
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            fun enterFavorites() {
                composeRule.onNodeWithTag("main_tab_me").performClick()
                composeRule.onNodeWithTag("me_item_favorites").performScrollTo().performClick()
            }
            fun awaitTag(tag: String) {
                composeRule.waitUntil(5_000) { composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
            }
            enterFavorites()
            awaitTag("favorites_folder_42")
            val search = composeRule.onNodeWithTag("favorites_search_input")
            search.performTextInput("技")
            composeRule.onNodeWithTag("favorites_folder_42").performClick()
            awaitTag("favorites_item_BV1mAam6tEL8")
            search.performTextInput("公开")
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("公开演示").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("favorites_item_BV1mAam6tEL8").performClick()
            awaitTag("reader_chat_input")
            enterFavorites()
            awaitTag("favorites_item_BV1mAam6tEL8")
            search.assertTextContains("公开")
            composeRule.onNodeWithTag("favorites_back_button").performClick()
            search.assertTextContains("技")
            composeRule.onNodeWithTag("favorites_back_button").performClick()
            composeRule.onNodeWithTag("me_item_favorites").performScrollTo().performClick()
            awaitTag("favorites_folder_42")
            composeRule.onNodeWithTag("favorites_search_clear").assertDoesNotExist()
        }
    }

    private fun openAiEditor(store: ReaderStore) {
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                AppNavHost(
                    store = store,
                    initialOnboarded = true,
                    launchRequest = null,
                    onLaunchRequestConsumed = {}
                )
            }
        }
        composeRule.onNodeWithTag("main_tab_me").performClick()
        composeRule.onNodeWithTag("me_item_settings").performScrollTo().performClick()
        composeRule.onNodeWithTag("settings_entry_ai").performScrollTo().performClick()
        composeRule.onNodeWithTag("provider_add_ai").performScrollTo().performClick()
        composeRule.waitUntil(5000) {
            composeRule.onAllNodesWithTag("provider_advanced").fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun captureLayout(name: String, tag: String) {
        if (InstrumentationRegistry.getArguments().getString("layoutScreenshots") != "true") return
        val image = composeRule.onNodeWithTag(tag).captureToImage().asAndroidBitmap()
        File(context.cacheDir, "layout-$name.png").outputStream().use {
            image.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test
    fun firstAiSetupOpensDeepSeekKeyPageAndCustomHasNoLink() {
        withIsolatedStore { store, _ ->
            openAiEditor(store)
            composeRule.onNode(hasText("DeepSeek") and isSelectable()).assertIsSelected()
            captureLayout("ai-presets", "provider_editor_screen")
            composeRule.onNodeWithTag("provider_field_id").assertDoesNotExist()
            composeRule.onNodeWithTag("provider_advanced").performScrollTo().performClick()
            composeRule.onNodeWithTag("provider_field_id").assertTextContains("deepseek")
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val filter = IntentFilter(Intent.ACTION_VIEW).apply {
                addDataScheme("https")
                addDataAuthority("platform.deepseek.com", null)
                addDataPath("/api_keys", PatternMatcher.PATTERN_LITERAL)
            }
            val monitor = instrumentation.addMonitor(filter, null, true)
            try {
                composeRule.onNodeWithTag("provider_get_api_key").performScrollTo().performClick()
                composeRule.runOnIdle { assertEquals(1, monitor.hits) }
            } finally {
                instrumentation.removeMonitor(monitor)
            }
            composeRule.onNodeWithText("自定义 HTTPS").performScrollTo().performClick()
            composeRule.onNodeWithTag("provider_get_api_key").assertDoesNotExist()
        }
    }

    @Test
    fun addingAnotherAiPlatformKeepsShortcutsAndProtectsDraftOnSwitch() {
        withIsolatedStore { store, _ ->
            runBlocking { store.saveProviders(ProviderFamily.AI, listOf(chatProvider("defaultProvider"))).getOrThrow() }
            openAiEditor(store)
            composeRule.onNodeWithText("ModelScope").assertIsDisplayed().performClick()
            composeRule.onNodeWithText("Kimi").performClick().assertIsSelected()
            composeRule.onNodeWithText("全部平台").performClick()
            captureLayout("ai-sheet", "ai_preset_sheet")
            composeRule.onNodeWithTag("ai_preset_search").performTextInput("googleapis.com")
            composeRule.onNodeWithText("Gemini").performClick()
            composeRule.onNodeWithText("Gemini").assertIsDisplayed()
            composeRule.onNodeWithText("MiniMax").assertIsDisplayed()
            val key = composeRule.onNodeWithTag("provider_field_api_key")
            key.performScrollTo().performTextInput(UUID.randomUUID().toString())
            val go = composeRule.onNode(hasText("OpenCode Go") and isSelectable())
            go.performScrollTo().performClick()
            composeRule.onNodeWithText("继续编辑").performClick()
            composeRule.onNodeWithText("Gemini").assertIsDisplayed()
            go.performClick()
            composeRule.onNodeWithText("切换平台").performClick()
            go.assertIsSelected()
            composeRule.onNodeWithText("输入 API Key").performScrollTo().assertIsDisplayed()
            composeRule.onNodeWithTag("provider_advanced").performScrollTo().performClick()
            composeRule.onNodeWithTag("provider_field_base_url").assertTextContains("https://opencode.ai/zen/go/v1")
        }
    }

    @Test
    fun narrowAiPickerRecoversFromEmptySearchAndKeepsTheFifthShortcut() {
        withIsolatedStore { store, _ ->
            composeRule.setContent {
                DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(320.dp, 800.dp))) {
                    BiliScriptTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, fontSizeScale = 130) {
                        ProviderEditorScreen(ProviderEditorRoute(ProviderFamily.AI.wireValue, "preset:deepseek"), store, {})
                    }
                }
            }
            composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("全部平台").fetchSemanticsNodes().isNotEmpty() }
            val go = composeRule.onNodeWithText("OpenCode Go")
            val more = composeRule.onNodeWithText("全部平台")
            val goBounds = go.assertIsDisplayed().getUnclippedBoundsInRoot()
            val moreBounds = more.assertIsDisplayed().getUnclippedBoundsInRoot()
            assertTrue(goBounds.right <= moreBounds.left || goBounds.bottom <= moreBounds.top)
            val first = composeRule.onNodeWithText("ModelScope").getUnclippedBoundsInRoot()
            val second = composeRule.onNodeWithText("Kimi").getUnclippedBoundsInRoot()
            assertTrue(goBounds.bottom - goBounds.top <= second.top - first.top)
            captureLayout("ai-narrow", "provider_editor_screen")
            more.performClick()
            val title = composeRule.onNodeWithText("选择 AI 平台").getUnclippedBoundsInRoot()
            val close = composeRule.onNodeWithContentDescription("关闭").getUnclippedBoundsInRoot()
            assertTrue(title.right <= close.left)
            val search = composeRule.onNodeWithTag("ai_preset_search")
            search.performTextInput("nothing.invalid")
            composeRule.onNodeWithText("未找到匹配的平台，请换个名称或域名。").assertIsDisplayed()
            composeRule.onNodeWithContentDescription("清除搜索内容").performClick()
            search.performTextInput("商汤")
            composeRule.onNodeWithText("SenseNova 商汤").performClick()
            composeRule.onNodeWithText("SenseNova 商汤").assertIsDisplayed()
            go.performClick().assertIsSelected()
            more.assertIsDisplayed()
        }
    }

    private fun configureThinkingModels(store: ReaderStore, level: String) = runBlocking {
        val _ = store.saveProviders(
            ProviderFamily.AI,
            listOf(
                ProviderInput(
                    id = "ds", name = "DeepSeek", presetId = "deepseek", baseUrl = "https://api.deepseek.com",
                    models = listOf("deepseek-v4-pro"), apiKey = UUID.randomUUID().toString()
                ),
                ProviderInput(
                    id = "qw", name = "Qwen", presetId = "qwen", baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1",
                    models = listOf("qwen3.8-max", "qwen-plus"), apiKey = UUID.randomUUID().toString()
                )
            )
        ).getOrThrow()
        store.updateSettings(JSONObject().put("chatThinkingLevel", level)).getOrThrow()
    }

    @Test
    fun chatThinkingSurvivesReopeningAndAllowsPlatformDefault() {
        withIsolatedStore { store, _ ->
            configureThinkingModels(store, "low")
            var generation by mutableStateOf(0)
            composeRule.setContent {
                key(generation) {
                    BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                        AppNavHost(
                            store = store,
                            initialOnboarded = true,
                            launchRequest = null,
                            onLaunchRequestConsumed = {},
                            imeVisibleOverride = false
                        )
                    }
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            waitForThinkingText("轻度")
            composeRule.onNodeWithText("轻度").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_thinking_option_inherit").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_thinking_option_low").assertIsSelected()
            composeRule.onNodeWithTag("chat_thinking_option_medium").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_thinking_option_max").assertTextContains("最高").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_thinking_option_high").performClick()
            composeRule.waitUntil(5000) { store.settings.value.chatThinkingLevel == "high" }
            waitForThinkingText("高")
            composeRule.onNodeWithText("高").assertIsDisplayed()
            composeRule.runOnIdle { generation++ }
            val saved = runBlocking { store.refreshSettings().getOrThrow() }
            assertEquals("high", saved.chatThinkingLevel)
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            waitForThinkingText("高")
            composeRule.onNodeWithText("高").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_thinking_option_default").performClick()
            composeRule.waitUntil(5000) { store.settings.value.chatThinkingLevel == "default" }
            waitForThinkingText("默认")
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_thinking_option_inherit").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_thinking_option_default").assertIsSelected()
            assertEquals("default", store.settings.value.chatThinkingLevel)
        }
    }

    @Test
    fun switchingChatModelsResolvesEffortAndToggleWithoutLosingPreference() {
        withIsolatedStore { store, _ ->
            configureThinkingModels(store, "high")
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store = store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            waitForThinkingText("高")
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_model_option_qwen3.8-max").performClick()
            waitForThinkingText("中")
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_thinking_option_medium").assertTextContains("中").assertIsSelected()
            composeRule.onNodeWithTag("chat_thinking_option_high").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_thinking_option_xhigh").assertIsDisplayed()
            composeRule.onNodeWithText("当前模型不支持「高」，已使用「中」").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_model_option_qwen-plus").performClick()
            waitForThinkingText("开启")
            composeRule.onNodeWithTag("chat_model_selector").performClick()
            composeRule.onNodeWithTag("chat_thinking_option_high").assertTextContains("开启").assertIsSelected()
            composeRule.onNodeWithTag("chat_thinking_option_low").assertDoesNotExist()
            composeRule.onNodeWithText("当前模型不支持「高」，已使用「中」").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_model_option_deepseek-v4-pro").performClick()
            waitForThinkingText("高")
            assertEquals("high", store.settings.value.chatThinkingLevel)
        }
    }

    private fun waitForThinkingText(text: String) {
        composeRule.waitUntil(5000) { composeRule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun chatHistoryFollowsCenterDragAndOpensOnShortFling() {
        withIsolatedStore { store, _ ->
            val haptics = composeRule.setContentRecordingHaptics {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(
                        store = store,
                        initialOnboarded = true,
                        launchRequest = null,
                        onLaunchRequestConsumed = {},
                        imeVisibleOverride = false
                    )
                }
            }
            composeRule.onNodeWithTag("main_tab_chat").performClick()
            val chat = composeRule.onNodeWithTag("unified_chat_screen")
            val drawer = composeRule.onNodeWithTag("unified_chat_history_drawer")
            val closed = drawer.getUnclippedBoundsInRoot()
            val drawerWidth = closed.right - closed.left
            chat.performTouchInput {
                down(center)
                moveBy(Offset(width * 0.15f, 0f), delayMillis = 150)
            }
            val first = drawer.getUnclippedBoundsInRoot().right
            chat.performTouchInput {
                moveBy(Offset(width * 0.15f, 0f), delayMillis = 150)
            }
            val second = drawer.getUnclippedBoundsInRoot().right
            chat.performTouchInput { up() }
            assertTrue(
                "Drawer positions: $closed, $first, $second",
                closed.right < first && first < second && second < closed.right + drawerWidth
            )
            val bounds = chat.getUnclippedBoundsInRoot()
            assertEquals((bounds.right - bounds.left).value * 0.15f, (second - first).value, 1f)
            drawer.assertIsNotDisplayed()

            composeRule.mainClock.autoAdvance = false
            chat.performTouchInput {
                swipeRight(startX = centerX, endX = width * 0.78f, durationMillis = 100)
            }
            composeRule.mainClock.advanceTimeBy(64)
            val moving = drawer.getUnclippedBoundsInRoot().right
            assertTrue("Drawer at release: $moving", moving > second && moving < closed.right + drawerWidth)
            chat.performTouchInput { down(center) }
            composeRule.mainClock.advanceTimeBy(64)
            val held = drawer.getUnclippedBoundsInRoot().right
            assertEquals(moving.value, held.value, 1f)
            chat.performTouchInput { moveBy(Offset(-width * 0.2f, 0f)) }
            composeRule.mainClock.advanceTimeByFrame()
            val reversed = drawer.getUnclippedBoundsInRoot().right
            assertTrue("Drawer after reversing: $held -> $reversed", reversed < held)
            chat.performTouchInput {
                moveBy(Offset(-width * 0.2f, 0f))
                up()
            }
            composeRule.mainClock.autoAdvance = true
            drawer.assertIsNotDisplayed()
            assertTrue(haptics.isEmpty())

            chat.performTouchInput {
                swipeRight(startX = centerX, endX = width * 0.78f, durationMillis = 100)
            }
            composeRule.onNodeWithTag("unified_chat_drawer_search").assertIsDisplayed()
            assertEquals(listOf(HapticFeedbackType.GestureEnd), haptics)
            drawer.performTouchInput { swipeLeft() }
            drawer.assertIsNotDisplayed()
            assertEquals(listOf(HapticFeedbackType.GestureEnd, HapticFeedbackType.GestureEnd), haptics)
        }
    }

    @Test
    fun libraryAddsTwoHighlightsToAnUnsentQuestion() {
        withIsolatedStore { store, host ->
            val clip = "bilibili|BV1mAam6tEL8|123"
            runBlocking {
                val _ = store.refreshSettings().getOrThrow()
                val _ = host.storage.history.saveHighlights(clip, """[{"id":"a","text":"卷积"},{"id":"b","text":"池化"}]""")
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("比较原理")
            Espresso.closeSoftKeyboard()
            composeRule.onNodeWithTag("main_tab_companion").performClick()
            composeRule.onNodeWithTag("open_library").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("library_select_highlight:$clip:a").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("library_select_highlight:$clip:a").performClick()
            composeRule.onNodeWithTag("library_select_highlight:$clip:b").performClick()
            composeRule.onNodeWithTag("library_ask").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("引用的 2 份资料.txt").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("reader_chat_input").assertTextContains("比较原理")
            composeRule.onNodeWithText("引用的 2 份资料.txt").performClick()
            composeRule.onNodeWithText("卷积", substring = true).assertIsDisplayed()
            composeRule.onNodeWithText("池化", substring = true).assertIsDisplayed()
        }
    }

    @Test
    fun bottomThreeTabsSwitchOrderAndAdaptToWideNavigationRail() {
        withIsolatedStore { store, _ ->
            var wide by mutableStateOf(false)

            val haptics = composeRule.setContentRecordingHaptics {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(
                        if (wide) DpSize(760.dp, 900.dp) else DpSize(412.dp, 915.dp)
                    )
                ) {
                    BiliScriptTheme(mode = settings.readerTheme, palette = settings.readerPalette) {
                        AppNavHost(
                            store = store,
                            initialOnboarded = true,
                            launchRequest = null,
                            onLaunchRequestConsumed = {},
                            imeVisibleOverride = false
                        )
                    }
                }
            }

            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()
            val navBounds = composeRule.onNodeWithTag("main_bottom_nav").getUnclippedBoundsInRoot()
            val pillBounds = composeRule.onNodeWithTag("main_bottom_nav_pill").getUnclippedBoundsInRoot()
            val navWidth = navBounds.right - navBounds.left
            val pillWidth = pillBounds.right - pillBounds.left
            assertTrue(
                "Expected compact floating bottom pill (<70% of container), got pill=$pillWidth nav=$navWidth",
                pillWidth < navWidth * 0.70f
            )
            composeRule.onNodeWithTag("main_nav_rail").assertDoesNotExist()
            composeRule.onNodeWithTag("unified_chat_screen").assertIsDisplayed()
            composeRule.onNodeWithText("可按住 转文字").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_quick_prompts_column").assertDoesNotExist()
            composeRule.onNodeWithTag("chat_quick_prompts_row").assertDoesNotExist()

            composeRule.onNodeWithTag("main_tab_me").assertPressTintAndCancel(x = 0.16f, y = 0.5f)
            composeRule.onNodeWithTag("unified_chat_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav_pill").performTouchInput {
                swipeRight(startX = width / 6f, endX = centerX, durationMillis = 500)
            }
            composeRule.waitForIdle()
            assertEquals(listOf(HapticFeedbackType.SegmentTick), haptics)
            composeRule.onNodeWithTag("companion_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithText("我的资料").assertIsDisplayed()

            // Right tab: Me (我) shows 3-section structure and subpages hide bottom nav
            composeRule.onNodeWithTag("main_tab_me").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("me_item_history").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("watch_history_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertDoesNotExist()

            composeRule.onNodeWithTag("watch_history_back_button").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()

            // Wide screen switches to left NavigationRail preserving selected tab
            wide = true
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("main_nav_rail").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertDoesNotExist()
            composeRule.onNodeWithTag("me_tab_screen").assertIsDisplayed()
        }
    }

    @Test
    fun meTabAccountGroupsHideLogoutWhenAnonymousAndShowConfirmWhenAuthenticated() {
        var refreshed = false
        var logoutRequested = false

        composeRule.setContent {
            var account by remember { mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous) }
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                MeTabContent(
                    accountState = account,
                    onRefreshAccount = { refreshed = true },
                    onOpenAuthLogin = {
                        account = AuthAccountState.Authenticated(mid = 88001L, uname = "伴读用户")
                    },
                    onOpenWatchHistory = {},
                    onOpenFavorites = {},
                    onOpenWatchLater = {},
                    onOpenSettings = {},
                    onRequestLogout = { logoutRequested = true }
                )
            }
        }

        // Anonymous: login row visible, logout row hidden
        composeRule.onNodeWithTag("me_account_login_row").assertIsDisplayed()
        composeRule.onNodeWithTag("me_item_history").assertIsDisplayed()
        composeRule.onNodeWithTag("me_item_favorites").assertIsDisplayed()
        composeRule.onNodeWithTag("me_item_watchlater").assertIsDisplayed()
        composeRule.onNodeWithTag("me_item_settings").assertIsDisplayed()
        composeRule.onNodeWithTag("me_item_logout").assertDoesNotExist()

        // Authenticated: account card refreshable and logout row visible
        composeRule.onNodeWithTag("me_account_login_row").performClick()
        composeRule.onNodeWithTag("account_uname").assertIsDisplayed()
        composeRule.onNodeWithTag("account_mid").assertIsDisplayed()
        composeRule.onNodeWithTag("me_account_card").performClick()
        assertTrue(refreshed)

        composeRule.onNodeWithTag("me_item_logout")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertTrue(logoutRequested)
    }

    @Test
    fun keyboardShowsTwoCompleteQuestionsAndSwipesToTheThird() {
        val questions = listOf(
            "结构强度设计问题具体是哪个环节设计不到位？",
            "工程塑料踏板在国内外车企中普及到什么程度了？",
            "这13套专项测试和241项参数到底测出了什么？"
        )
        var imeVisible by mutableStateOf(true)
        var sentPrompt: String? = null
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatPanel(
                    input = ChatPanelInput(
                        messages = emptyList(),
                        overview = {},
                        overviewQuestions = questions,
                        onSendQuickPrompt = { sentPrompt = it },
                        imeVisibleOverride = imeVisible
                    ),
                    modifier = Modifier.size(width = 320.dp, height = 480.dp)
                )
            }
        }

        val row = composeRule.onNodeWithTag("chat_quick_prompts_row")
        val viewport = row.getUnclippedBoundsInRoot()
        fun assertComplete(index: Int) {
            val chip = composeRule.onNodeWithTag("chat_quick_prompt_$index")
            val bounds = chip.getUnclippedBoundsInRoot()
            assertTrue(bounds.left >= viewport.left && bounds.right <= viewport.right)
            val layouts = mutableListOf<TextLayoutResult>()
            chip.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
            assertFalse(layouts.single().hasVisualOverflow)
        }
        assertComplete(0)
        assertComplete(1)
        composeRule.onNodeWithTag("chat_quick_prompt_2").assertIsNotDisplayed()
        row.performTouchInput { swipeLeft() }
        assertComplete(2)
        composeRule.onNodeWithTag("chat_quick_prompt_2").performClick()
        assertEquals(questions[2], sentPrompt)

        composeRule.runOnIdle { imeVisible = false }
        row.assertDoesNotExist()
        composeRule.onNodeWithTag("chat_quick_prompts_column").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_quick_prompt_0").performClick()
        assertEquals(questions[0], sentPrompt)
    }

    @Test
    fun generalChatHidesSaveToNotesAndVideoQuickPrompts() {
        val assistantMsg = ChatMessageRecord(
            id = "m_assistant",
            role = "assistant",
            content = "这是纯通用对话的回复。"
        )
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                ChatPanel(
                    input = ChatPanelInput(
                        messages = listOf(assistantMsg),
                        isVideoContext = false,
                    )
                )
            }
        }

        composeRule.onNodeWithText("这是纯通用对话的回复。").assertIsDisplayed()
        composeRule.onNodeWithText("存入笔记").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_quick_prompts_row").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_quick_prompts_column").assertDoesNotExist()
    }

    @Test
    fun shareSheetSwitchesBetweenChatAndSubtitlesWithoutForcingFullscreen() {
        val rawClip = JSONObject()
            .put("aid", 123L)
            .put("bvid", "BV1share00001")
            .put("cid", 101L)
            .put("pageIndex", 1)
            .put("url", "https://www.bilibili.com/video/BV1share00001")
            .put("title", "分享浮层测试视频")
        val snapshot = ReaderSnapshotModel(
            clipKey = "bilibili|BV1share00001|101",
            pages = listOf(
                VideoPageItem("上集", "https://www.bilibili.com/video/BV1share00001?p=1", 1, 101L),
                VideoPageItem("下集", "https://www.bilibili.com/video/BV1share00001?p=2", 2, 102L)
            ),
            clip = VideoClip(
                clipKey = "bilibili|BV1share00001|101",
                bvid = "BV1share00001",
                aid = 123L,
                cid = 101L,
                pageIndex = 1,
                totalPages = 2,
                title = "分享浮层测试视频",
                author = "测试UP",
                url = "https://www.bilibili.com/video/BV1share00001",
                durationSec = 120.0,
                subtitleFetchState = "ready",
                subtitleBody = listOf(SubtitleCue(0.0, 5.0, "示例字幕")),
                rawClipJson = rawClip
            )
        )
        var fullscreen by mutableStateOf(false)
        var width by mutableStateOf(400.dp)
        var activeTab by mutableStateOf(READER_TAB_CHAT)
        var dismissed = 0
        composeRule.mainClock.autoAdvance = false

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                DraggableCompanionSheet(
                    detent = if (fullscreen) CompanionSheetDetent.Full else CompanionSheetDetent.Half,
                    onDetentChange = { fullscreen = it == CompanionSheetDetent.Full },
                    onDismiss = { dismissed++ },
                    inlineHandle = true,
                    modifier = Modifier.size(width = width, height = 720.dp)
                ) { _, close ->
                    ReaderWorkspaceContent(
                        snapshot = snapshot,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = activeTab,
                        onSelectTab = { activeTab = it },
                        onRetryLoad = {},
                        onExitVideo = close,
                        onOpenMultiPagePicker = {},
                        onJumpToBilibili = {},
                        applySystemInsets = false,
                        subtitlesContent = { androidx.compose.material3.Text("字幕区内容") },
                        chatContent = { androidx.compose.material3.Text("浮层对话主体") },
                        shareFocusChatMode = true,
                        onOpenConversationHistory = {},
                        sheetIsFullscreen = fullscreen,
                        onToggleSheetFullscreen = { fullscreen = !fullscreen }
                    )
                }
            }
        }

        val sheet = composeRule.onNodeWithTag("companion_sheet_surface")
        composeRule.mainClock.advanceTimeBy(96L)
        val entering = sheet.getUnclippedBoundsInRoot()
        composeRule.mainClock.autoAdvance = true
        composeRule.onNodeWithText("浮层对话主体").assertIsDisplayed()
        val settled = sheet.getUnclippedBoundsInRoot()
        assertTrue(entering.top > settled.top && entering.top < settled.bottom)
        composeRule.onNodeWithTag("reader_title").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_chat_history_button").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_multip_button").assertIsDisplayed()
        val close = composeRule.onNodeWithTag("share_close_button").assertIsDisplayed()
        val handle = composeRule.onNodeWithTag("companion_sheet_handle").getUnclippedBoundsInRoot()
        val closeBounds = close.getUnclippedBoundsInRoot()
        assertTrue(closeBounds.right < handle.left && closeBounds.top == handle.top)
        composeRule.onNodeWithText("字幕").performClick()
        composeRule.onNodeWithText("字幕区内容").assertIsDisplayed()
        assertEquals(settled.top, sheet.getUnclippedBoundsInRoot().top)
        composeRule.onNodeWithTag("reader_notes_button").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_toggle_fullscreen_button")
            .assertIsDisplayed()
            .performClick()
        assertTrue(fullscreen)
        composeRule.onNodeWithContentDescription("恢复半屏").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_history_button").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_multip_button").assertIsDisplayed()

        width = 320.dp
        val speaker = composeRule.onNodeWithTag("chat_auto_read").assertWidthIsAtLeast(44.dp).getUnclippedBoundsInRoot()
        val resize = composeRule.onNodeWithTag("reader_toggle_fullscreen_button").assertWidthIsAtLeast(44.dp).getUnclippedBoundsInRoot()
        val grip = composeRule.onNodeWithTag("companion_sheet_handle").getUnclippedBoundsInRoot()
        assertTrue(grip.right <= speaker.left && speaker.right <= resize.left)
        composeRule.onNodeWithTag("reader_multip_button").assertIsDisplayed().assertWidthIsAtLeast(44.dp)
        composeRule.onNodeWithTag("reader_chat_history_button").assertIsDisplayed().assertWidthIsAtLeast(44.dp)
        composeRule.onNodeWithText("字幕区内容").assertIsDisplayed()
        composeRule.onNodeWithText("对话").performClick()
        composeRule.onNodeWithText("浮层对话主体").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("恢复半屏").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("reader_multip_button").assertIsDisplayed()
        composeRule.mainClock.autoAdvance = false
        close.performClick()
        composeRule.mainClock.advanceTimeBy(112L)
        val exiting = sheet.getUnclippedBoundsInRoot()
        assertTrue(exiting.top > settled.top && exiting.top < settled.bottom)
        assertEquals(0, dismissed)
        composeRule.mainClock.autoAdvance = true
        composeRule.waitForIdle()
        assertEquals(1, dismissed)
    }

    private fun interceptLaunch(expectedAction: String, action: () -> Unit): Intent {
        val outgoing = AtomicReference<Intent>()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val monitor = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (intent.action != expectedAction) return null
                outgoing.set(intent)
                return Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
            }
        }
        instrumentation.addMonitor(monitor)
        try {
            action()
            composeRule.waitUntil(15_000) { outgoing.get() != null }
            return outgoing.get()
        } finally {
            instrumentation.removeMonitor(monitor)
        }
    }

    private fun interceptChooser(action: () -> Unit): Intent {
        val chooser = interceptLaunch(Intent.ACTION_CHOOSER, action)
        return requireNotNull(chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
    }

    private fun pasteTarget(): VideoTarget {
        val app = context.videoTargets(VideoDelivery.PASTE, "com.android.settings").first()
        return requireNotNull(context.pinVideoTarget(app.component))
    }

    private fun openForPaste(target: VideoTarget) {
        val clip = VideoClip("paste", subtitleBody = listOf(SubtitleCue(12.0, 13.0, "原文字幕")))
        val opening = VideoOpening(delivery = VideoDelivery.PASTE, target = target)
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                SummaryDelivery(clip, opening, isCurrent = { true }, onCancel = {}, onDelivered = {})
            }
        }
    }

    @Test
    fun copyAndOpenLaunchesOnlyPinnedAppWithoutSendingExtras() {
        val target = pasteTarget()
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        try {
            val outgoing = interceptLaunch(Intent.ACTION_MAIN) { openForPaste(target) }
            assertEquals(target.component, outgoing.component)
            assertNull(outgoing.getStringExtra(Intent.EXTRA_TEXT))
            assertNull(outgoing.clipData)
            val text = requireNotNull(clipboard.primaryClip).getItemAt(0).text.toString()
            assertTrue(text.contains("[00:12] 原文字幕\n\n请根据以上视频字幕"))
        } finally {
            clipboard.clearPrimaryClip()
        }
    }

    @Test
    fun changedSignatureBlocksLaunchBeforeWritingClipboard() {
        val target = pasteTarget().copy(certificate = "invalid")
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val monitor = instrumentation.addMonitor(IntentFilter(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_LAUNCHER)
        }, null, true)
        try {
            clipboard.setPrimaryClip(ClipData.newPlainText("测试", "原有内容"))
            openForPaste(target)
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithText("目标应用已更改或不可用，请重新选择应用。").fetchSemanticsNodes().isNotEmpty()
            }
            assertEquals(0, monitor.hits)
            assertEquals("原有内容", requireNotNull(clipboard.primaryClip).getItemAt(0).text.toString())
        } finally {
            instrumentation.removeMonitor(monitor)
            clipboard.clearPrimaryClip()
        }
    }

    @Test
    fun newInstallSharesOnlyOriginalCaptionsWithoutChangingActiveVideo() {
        val server = PublicVideoServer()
        withIsolatedStore(server.client) { store, _ ->
            val active = runBlocking {
                val _ = store.refreshSettings().getOrThrow()
                store.openVideo("https://b23.tv/second").getOrThrow()
            }
            assertEquals(VideoOpenMode.SHARE, store.videoOpening.value?.mode)
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            val outgoing = interceptChooser {
                composeRule.onNodeWithTag("main_tab_companion").performClick()
                composeRule.onNodeWithTag("home_video_input").performTextInput("av42")
                composeRule.onNodeWithTag("home_open_button").performClick()
            }
            assertEquals(Intent.ACTION_SEND, outgoing.action)
            assertEquals("text/plain", outgoing.type)
            assertNull(outgoing.component)
            assertNull(outgoing.data)
            assertEquals(0, outgoing.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val text = requireNotNull(outgoing.getStringExtra(Intent.EXTRA_TEXT))
            assertTrue(text.contains("视频标题：公开演示"))
            assertTrue(text.contains("UP 主：作者"))
            assertTrue(text.contains("https://www.bilibili.com/video/BV1mAam6tEL8"))
            assertTrue(text.contains("[00:00] 公开字幕\n\n请根据以上视频字幕"))
            assertFalse(text.contains("Public captions"))
            assertFalse(text.contains("private="))
            assertEquals(active.clipKey, store.snapshot.value?.clipKey)
            assertEquals(0, server.unexpectedReads.get())
            assertEquals(0, server.translationReads.get())
        }
    }

    @Test
    fun missingCaptionsTranscribeOnceAndResumeTheOriginalShareWithoutAnAiAccount() {
        val server = AsrServer()
        withIsolatedStore(server.client) { store, host ->
            runBlocking {
                host.configureAsr()
                store.refreshSettings().getOrThrow()
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            val outgoing = interceptChooser {
                composeRule.onNodeWithTag("main_tab_companion").performClick()
                composeRule.onNodeWithTag("home_video_input").performTextInput("BV1mAam6tEL8")
                composeRule.onNodeWithTag("home_open_button").performClick()
            }
            val text = requireNotNull(outgoing.getStringExtra(Intent.EXTRA_TEXT))
            assertTrue(text.contains("语音片段 1"))
            assertTrue(text.contains("长音轨"))
            assertEquals(1, server.playRequests.get())
            assertEquals(1, server.uploads.size)
        }
    }

    @Test
    fun copyModeResumesAfterTranscriptionWithoutSendingTheTextToAnAiProvider() {
        val server = AsrServer()
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        withIsolatedStore(server.client) { store, host ->
            runBlocking {
                host.configureAsr()
                val _ = store.refreshSettings().getOrThrow()
                store.setVideoOpening(VideoOpening(VideoOpenMode.COPY))
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            try {
                clipboard.setPrimaryClip(ClipData.newPlainText("初始内容", "等待转写"))
                composeRule.onNodeWithTag("main_tab_companion").performClick()
                composeRule.onNodeWithTag("home_video_input").performTextInput("BV1mAam6tEL8")
                composeRule.onNodeWithTag("home_open_button").performClick()
                composeRule.waitUntil(20_000) {
                    clipboard.primaryClip?.getItemAt(0)?.text?.contains("语音片段 1") == true
                }
                assertTrue(clipboard.primaryClip!!.getItemAt(0).text.contains("请根据以上视频字幕"))
                assertEquals(1, server.uploads.size)
            } finally {
                clipboard.clearPrimaryClip()
            }
        }
    }

    @Test
    fun missingCaptionsFallBackToCurrentPartWithoutReusingPreviousVideo() {
        val server = PublicVideoServer()
        withIsolatedStore(server.client) { store, _ ->
            runBlocking {
                val _ = store.refreshSettings().getOrThrow()
                store.openVideo("av42").getOrThrow()
            }
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AppNavHost(store, initialOnboarded = true, launchRequest = null, onLaunchRequestConsumed = {})
                }
            }
            composeRule.onNodeWithTag("main_tab_companion").performClick()
            composeRule.onNodeWithTag("home_video_input").performTextInput("https://b23.tv/second")
            composeRule.onNodeWithTag("home_open_button").performClick()
            composeRule.waitUntil(15_000) {
                composeRule.onAllNodesWithTag("reader_subtitles_panel").fetchSemanticsNodes().isNotEmpty()
            }
            val clip = requireNotNull(store.snapshot.value).clip
            assertEquals(2, clip.pageIndex)
            assertTrue(clip.subtitleBody.isEmpty())
            composeRule.onNodeWithTag("subtitle_share_summary").assertDoesNotExist()
            assertEquals(0, server.unexpectedReads.get())
        }
    }

    @Test
    fun longSummaryRequiresConfirmationAndSharesTheEntireFileReadOnly() {
        val content = "完整原文".repeat(30_000) + "最后一句"
        val clip = VideoClip("long", subtitleBody = listOf(SubtitleCue(3601.0, 3602.0, content)))
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                SummaryDelivery(clip, VideoOpening(), isCurrent = { true }, onCancel = {}, onDelivered = {})
            }
        }
        composeRule.waitUntil(5_000) { composeRule.onAllNodesWithText("分享 TXT 文件").fetchSemanticsNodes().isNotEmpty() }
        val outgoing = interceptChooser { composeRule.onNodeWithText("分享 TXT 文件").performClick() }
        val uri = requireNotNull(outgoing.getParcelableExtra(Intent.EXTRA_STREAM, android.net.Uri::class.java))
        assertEquals("${context.packageName}.fileprovider", uri.authority)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, outgoing.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION)
        assertEquals(0, outgoing.flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        assertNull(outgoing.getStringExtra(Intent.EXTRA_TEXT))
        val text = requireNotNull(context.contentResolver.openInputStream(uri)).bufferedReader().use { it.readText() }
        assertTrue(text.contains("[01:00:01] $content\n\n请根据以上视频字幕"))
        assertEquals(1, context.contentResolver.delete(uri, null, null))
    }

    private fun withSearchableConversations(block: (ReaderStore, ReaderSnapshotModel) -> Unit) {
        withIsolatedStore(PublicVideoServer().client) { store, _ ->
            val opened = runBlocking {
                val snapshot = store.openVideo("BV1mAam6tEL8").getOrThrow()
                suspend fun seed(id: String, key: String, title: String, question: String, answer: String) {
                    store.saveConversation(
                        JSONObject()
                            .put("id", if (key == GENERAL_CHAT_CONTEXT_KEY) GENERAL_MAIN_STREAM_ID else id)
                            .put("kind", "chat")
                            .put("contextKey", key)
                            .put("isVideoContext", key != GENERAL_CHAT_CONTEXT_KEY)
                            .put("title", title)
                            .put("messages", JSONArray()
                                .put(JSONObject().put("role", "user").put("content", question).put("segmentId", id))
                                .put(JSONObject().put("role", "assistant").put("content", answer)))
                    ).getOrThrow()
                }
                seed("general", GENERAL_CHAT_CONTEXT_KEY, "通用提问", "解释轨道周期", "需要哪些条件？")
                seed("video", snapshot.clipKey, "课堂笔记", "谈谈开普勒定律", "轨道周期与半长轴有关")
                seed("other", snapshot.clipKey, "延伸阅读", "哪里能找到书单？", "查看课程简介")
                snapshot
            }
            block(store, opened)
        }
    }

    @Test
    fun videoReaderSwitchesBetweenSavedAnswerAndTranslatedCaptions() = withSearchableConversations { store, opened ->
        runBlocking { store.updateSettings(JSONObject().put("readerBilingualTargetLang", "ja")).getOrThrow() }
        val launch = MainLaunchRequest(
            requestId = 1, input = opened.clip.url, clipKey = opened.clipKey,
            conversationId = "video", skipAutoOverview = true
        )
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                AppNavHost(store, initialOnboarded = true, launchRequest = launch, onLaunchRequestConsumed = {})
            }
        }
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithText("谈谈开普勒定律").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithContentDescription("更多回答操作").performScrollTo().assertIsDisplayed()
        captureLayout("reader-chat", "main_tab_shell")
        composeRule.onNodeWithTag("chat_tools_button").performClick()
        composeRule.onNodeWithTag("chat_auto_read").assertIsDisplayed()
        Espresso.pressBack()
        composeRule.onNodeWithText("字幕").performClick().assertIsSelected()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodes(hasText("翻译") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("公开字幕").assertIsDisplayed()
        composeRule.onNodeWithText("搜索 1 条字幕").assertIsDisplayed()
        captureLayout("reader-subtitles", "main_tab_shell")
        composeRule.onNodeWithText("翻译").performClick()
        composeRule.waitUntil(10_000) {
            composeRule.onAllNodesWithText("译文").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("译文").assertIsSelected()
        composeRule.onNodeWithText("公開字幕").assertIsDisplayed()
        captureLayout("reader-translated", "main_tab_shell")
        composeRule.onNodeWithText("原文").performClick().assertIsSelected()
        composeRule.onNodeWithText("公开字幕").assertIsDisplayed()
        composeRule.onNode(hasText("对话") and hasAnyAncestor(hasTestTag("reader_video_tabs"))).performClick()
        composeRule.onNodeWithText("谈谈开普勒定律").assertIsDisplayed()
        ask("/new")
        composeRule.onNodeWithText("谈谈开普勒定律").assertDoesNotExist()
        composeRule.onNodeWithText("字幕").performClick()
        composeRule.onNodeWithText("公开字幕").assertIsDisplayed()
    }

    @Test
    fun drawerSearchOpensGeneralAndVideoConversationsInTheSameList() = withSearchableConversations { store, opened ->
        val launch = MainLaunchRequest(1, input = opened.clip.url, clipKey = opened.clipKey, isNewConversation = true)
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                AppNavHost(store, initialOnboarded = true, launchRequest = launch, onLaunchRequestConsumed = {})
            }
        }
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_drawer_button").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithText("当前视频").assertDoesNotExist()
        composeRule.onNodeWithText("全部").assertDoesNotExist()
        composeRule.onNodeWithTag("drawer_new_conversation").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_drawer_close").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("轨道周期")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("轨道周期与半长轴有关", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_item_general").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("解释轨道周期", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("轨道周期与半长轴有关", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_item_other").assertDoesNotExist()
        composeRule.onNodeWithTag("unified_chat_drawer_search_clear").performClick()
        composeRule.onNodeWithTag("unified_chat_item_other").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_item_general").assertIsDisplayed()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("需要哪些条件")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithTag("unified_chat_item_general").performClick()
        composeRule.onNodeWithTag("unified_chat_top_title").assertTextContains("解释轨道周期")
        composeRule.onNodeWithTag("reader_chat_input").performTextInput("通用草稿")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("半长轴")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_item_video").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_item_video").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("谈谈开普勒定律").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_chat_input").assertTextContains("").performTextInput("视频草稿")
        Espresso.closeSoftKeyboard()
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("书单")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_item_other").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_item_other").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("哪里能找到书单？").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_chat_input").assertTextContains("")
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithTag("unified_chat_drawer_search").performTextInput("开普勒")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_item_video").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_item_video").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("谈谈开普勒定律").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_chat_input").assertTextContains("视频草稿")
        Espresso.pressBack()
        composeRule.onNodeWithTag("reader_chat_input").assertTextContains("通用草稿")
    }

    @Test
    fun videoHistoryOpensSearchResultAndRefreshesAfterDeletion() = withSearchableConversations { store, opened ->
        val route = ReaderRoute(input = opened.clip.url, clipKey = opened.clipKey, isNewConversation = true)
        composeRule.setContent {
            BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                ReaderWorkspaceScreen(route, store, onExitVideo = {}, onOpenSettings = {}, onOpenAuthLogin = {})
            }
        }
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("unified_chat_drawer_button").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("reader_history_search").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_history_search").performTextInput("轨道周期")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("轨道周期与半长轴有关", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_conversation_item_general").assertDoesNotExist()
        composeRule.onNodeWithTag("reader_conversation_item_video").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("谈谈开普勒定律").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithTag("reader_history_search").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_history_search").assertTextContains("").performTextInput("书单")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("哪里能找到书单？", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_conversation_delete_other").performClick()
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("没有找到匹配的对话。").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("reader_history_search_clear").performClick()
        composeRule.onNodeWithTag("reader_conversation_item_video").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_conversation_item_other").assertDoesNotExist()
    }

    @Test
    fun newVideoTopicKeepsReaderAndSelectingGeneralHistoryReturnsToMainChat() {
        val video = "BV1mAam6tEL8"
        val client = OkHttpClient.Builder().proxy(Proxy.NO_PROXY).addInterceptor { chain ->
            val request = chain.request()
            val data = when (request.url.encodedPath) {
                "/x/web-interface/view" -> """{"bvid":"$video","aid":42,"title":"三Tab联调视频","owner":{"name":"测试频道","mid":7},"duration":180,"pages":[{"page":1,"cid":101,"part":"P1"}]}"""
                "/x/player/wbi/v2" -> """{"subtitle":{"subtitles":[]}}"""
                "/x/tag/archive/tags" -> "[]"
                "/x/frontend/finger/spi" -> """{"b_3":"fixture3","b_4":"fixture4"}"""
                else -> "{}"
            }
            request.reply(200, """{"code":0,"data":$data}""".toByteArray())
        }.build()

        withIsolatedStore(httpClient = client) { store, _ ->
            store.setVideoOpening(VideoOpening(VideoOpenMode.READER))
            runBlocking {
                val generalConv = JSONObject()
                    .put("id", GENERAL_MAIN_STREAM_ID)
                    .put("kind", "chat")
                    .put("title", "通用问题记录")
                    .put("contextKey", GENERAL_CHAT_CONTEXT_KEY)
                    .put("contextTitle", "")
                    .put("contextUrl", "")
                    .put("isVideoContext", false)
                    .put("createdAt", 1765700000000L)
                    .put("updatedAt", 1765700000000L)
                    .put("messages", JSONArray().put(JSONObject()
                        .put("role", "user").put("content", "你好").put("segmentId", "conv_general_1")))
                store.saveConversation(generalConv).getOrThrow()
            }

            var forcedHeight by mutableStateOf(915.dp)

            composeRule.setContent {
                val settings by store.settings.collectAsState()
                DeviceConfigurationOverride(
                    DeviceConfigurationOverride.ForcedSize(DpSize(412.dp, forcedHeight))
                ) {
                    BiliScriptTheme(mode = settings.readerTheme, palette = settings.readerPalette) {
                        AppNavHost(
                            store = store,
                            initialOnboarded = true,
                            launchRequest = null,
                            onLaunchRequestConsumed = {},
                            imeVisibleOverride = false
                        )
                    }
                }
            }

            composeRule.onNodeWithTag("main_tab_companion").performClick()
            composeRule.onNodeWithTag("home_video_input").performTextInput(video)
            composeRule.onNodeWithTag("home_open_button").performClick()

            composeRule.waitUntil(10_000) {
                composeRule.onAllNodesWithTag("reader_chat_input").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("unified_chat_screen").assertIsDisplayed()
            composeRule.onNodeWithText("可按住 转文字").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_chat_input").assertIsNotFocused()
            composeRule.onNodeWithTag("reader_overview_panel").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_quick_prompt_0").assertDoesNotExist()
            composeRule.onNodeWithText("字幕").performClick()
            composeRule.onNodeWithTag("reader_subtitles_panel").assertIsDisplayed()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_subtitle_search").assertDoesNotExist()
            composeRule.onNodeWithText("概览").assertDoesNotExist()
            forcedHeight = 390.dp
            composeRule.onNodeWithTag("reader_top_bar").assertIsDisplayed()
            forcedHeight = 915.dp
            composeRule.onNodeWithTag("reader_subtitles_panel").assertIsDisplayed()
            composeRule.onNode(hasText("对话") and hasAnyAncestor(hasTestTag("reader_video_tabs")))
                .performClick().assertIsSelected()

            composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("unified_chat_item_conv_general_1").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("unified_chat_item_conv_general_1").assertIsDisplayed()
            composeRule.onNodeWithTag("drawer_new_conversation").assertIsDisplayed().performClick()
            composeRule.onNodeWithTag("reader_video_tabs").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_overview_panel").assertIsDisplayed()
            composeRule.onNodeWithTag("chat_empty_general").assertDoesNotExist()
            composeRule.onNodeWithTag("main_bottom_nav").assertIsDisplayed()
            composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
            composeRule.waitUntil(5_000) {
                composeRule.onAllNodesWithTag("unified_chat_item_conv_general_1").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithTag("unified_chat_item_conv_general_1").performClick()
            composeRule.onNodeWithTag("unified_chat_top_title").assertTextContains("你好")
            composeRule.onNodeWithTag("reader_video_tabs").assertDoesNotExist()
            composeRule.onNodeWithTag("unified_chat_new_button").performClick()
            composeRule.onNodeWithTag("chat_empty_general").assertIsDisplayed()
            composeRule.onNodeWithTag("reader_chat_input").performTextInput("带回通用对话")
            composeRule.onNodeWithTag("reader_chat_send").assertIsEnabled()
        }
    }
}
