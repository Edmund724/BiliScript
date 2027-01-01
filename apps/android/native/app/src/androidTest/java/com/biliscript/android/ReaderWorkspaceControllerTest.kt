package com.biliscript.android

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.mobile.reader.HighlightItem
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.mobile.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.net.Proxy
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class ReaderWorkspaceControllerTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun deleteDatabaseAndKey(database: String) {
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    @Test
    fun opensVideoPersistsHighlightsAndPreservesStateAcrossSameClipRouteRebind(): Unit = runBlocking {
        val server = PublicVideoServer()
        val database = "workspace-ctrl-open-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(server.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val parentScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        val controller = ReaderWorkspaceController(
            store = store,
            parentScope = parentScope,
            initialRoute = ReaderRoute(input = "BV1mAam6tEL8", initialTab = READER_TAB_SUBTITLES)
        )
        try {
            val loaded = withTimeout(15_000L) {
                controller.state.first {
                    it.matchedSnapshot?.clipKey == "bilibili|BV1mAam6tEL8|101" &&
                        it.effectiveSubtitles.isNotEmpty()
                }
            }
            assertEquals("公开字幕", loaded.effectiveSubtitles.first().content)
            assertEquals(listOf("开场", "讲解", "结尾"), loaded.matchedSnapshot!!.clip.chapters.map { it.title })

            controller.updateChatDraft(ChatComposerDraft(text = "追问要点"))
            controller.selectTab(READER_TAB_CHAT)
            val highlight = HighlightItem(
                id = "hl-ctrl-1",
                text = "公开字幕",
                from = 0.0,
                source = "subtitle",
                subtitleIndex = 0,
                createdAt = 100L
            )
            controller.saveHighlights(listOf(highlight))
            assertEquals(1, controller.state.value.highlights.size)

            controller.bindRoute(
                ReaderRoute(
                    input = loaded.matchedSnapshot.clip.url,
                    clipKey = loaded.matchedSnapshot.clipKey,
                    initialTab = READER_TAB_CHAT
                )
            )
            assertEquals("追问要点", controller.state.value.currentChatDraft.text)
            controller.close()

            val reopenedScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
            val reopened = ReaderWorkspaceController(
                store = store,
                parentScope = reopenedScope,
                initialRoute = ReaderRoute(
                    input = "BV1mAam6tEL8",
                    clipKey = "bilibili|BV1mAam6tEL8|101",
                    initialTab = READER_TAB_SUBTITLES
                )
            )
            try {
                val restored = withTimeout(10_000L) {
                    reopened.state.first {
                        it.matchedSnapshot?.clipKey == "bilibili|BV1mAam6tEL8|101" &&
                            it.highlights.isNotEmpty()
                    }
                }
                assertEquals(1, restored.highlights.size)
                assertEquals("hl-ctrl-1", restored.highlights[0].id)
                reopened.saveHighlights(emptyList())
                assertTrue(reopened.state.value.highlights.isEmpty())
                withTimeout(10_000L) {
                    store.snapshot.first { it?.highlights?.isEmpty() == true }
                }
            } finally {
                reopened.close()
                reopenedScope.cancel()
            }
        } finally {
            controller.close()
            parentScope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun targetLanguageTranslatesOnDemandAndReusesCompletedTranslation(): Unit = runBlocking {
        val server = PublicVideoServer()
        val database = "workspace-ctrl-translation-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(server.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val parentScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        val controller = ReaderWorkspaceController(
            store = store,
            parentScope = parentScope,
            initialRoute = ReaderRoute(input = "BV1mAam6tEL8", initialTab = READER_TAB_SUBTITLES)
        )
        try {
            withTimeout(15_000L) {
                controller.state.first {
                    it.matchedSnapshot?.clipKey == "bilibili|BV1mAam6tEL8|101" &&
                        it.effectiveSubtitles.isNotEmpty()
                }
            }
            withTimeout(10_000L) {
                store.settingsLoaded.first { it }
            }

            val languages = withTimeout(10_000L) {
                controller.state.first { it.languageView != null }.languageView!!
            }
            assertEquals("en", languages.effectiveTarget)
            assertFalse(languages.options.any { it.value == "zh" })
            controller.selectTargetLanguage("ja")
            withTimeout(10_000L) {
                controller.state.first { it.settings.readerBilingualTargetLang == "ja" && it.languageView?.effectiveTarget == "ja" }
            }
            assertFalse(controller.state.value.showTranslatedSubtitles)
            assertEquals(0, server.translationReads.get())

            controller.toggleSubtitleTranslation()
            val translated = withTimeout(15_000L) {
                controller.state.first {
                    it.showTranslatedSubtitles &&
                        it.activeTranslationTask == null &&
                        it.effectiveSecondary.isNotEmpty()
                }
            }
            assertEquals("公開字幕", translated.effectiveSecondary.first().content)
            assertEquals(1, server.translationReads.get())

            controller.toggleSubtitleTranslation()
            withTimeout(10_000L) {
                controller.state.first { !it.showTranslatedSubtitles }
            }
            assertEquals(1, server.translationReads.get())

            controller.toggleSubtitleTranslation()
            withTimeout(10_000L) {
                controller.state.first { it.showTranslatedSubtitles }
            }
            assertEquals(1, server.translationReads.get())

            controller.selectSubtitleTrack("12")
            val switched = withTimeout(10_000L) {
                controller.state.first { it.matchedSnapshot?.clip?.selectedSubtitleId == "12" && !it.subtitleLoading }
            }
            assertFalse(switched.showTranslatedSubtitles)
            assertEquals("Public captions", switched.effectiveSubtitles.single().content)
            assertTrue(switched.effectiveSecondary.isEmpty())
            assertEquals(1, server.translationReads.get())
        } finally {
            controller.close()
            parentScope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun videoQuestionWaitsForFinalCaptionsAndKeepsItsDraftOnFailure(): Unit = runBlocking {
        val server = AsrServer().apply { denyUpload = true }
        val questions = mutableListOf<String>()
        val client = server.client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                val buffer = okio.Buffer()
                request.body!!.writeTo(buffer)
                questions.add(buffer.readUtf8())
                request.reply(200, (sse("根据原文回答") + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream")
            }
        }.build()
        val database = "question-asr-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            host.configureAsr()
            val _ = store.refreshSettings().getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000) { reader.state.first { it.matchedSnapshot?.asrEligible == true && it.aiProviderConfigured } }
            assertEquals(0, server.playRequests.get())
            val draft = ChatComposerDraft(text = "视频讲了什么？")
            reader.updateChatDraft(draft)
            reader.sendChatMessage()
            val failed = withTimeout(20_000) { reader.state.first { it.chatError != null } }
            assertEquals(draft, failed.currentChatDraft)
            assertTrue(failed.chatMessages.isEmpty())
            assertTrue(questions.isEmpty())
            server.denyUpload = false
            reader.sendChatMessage()
            reader.confirmResume(checkNotNull(reader.state.value.resumeTranscription))
            reader.sendChatMessage()
            assertEquals(draft.text, reader.state.value.chatMessages.single().content)
            val next = ChatComposerDraft(text = "我还想问第二个问题")
            reader.updateChatDraft(next)
            val answered = withTimeout(20_000) {
                reader.state.first { it.chatMessages.lastOrNull()?.role == "assistant" }
            }
            assertTrue(questions.single().contains("语音片段 1"))
            assertTrue(questions.single().contains(draft.text))
            assertEquals(2, answered.chatMessages.size)
            assertEquals(next, answered.currentChatDraft)
            assertNull(answered.activeOverviewTask)
            assertEquals(2, server.playRequests.get())
        } finally {
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun cancelOrChangeConversationWhileWaitingNeverSendsTheQuestion(): Unit = runBlocking {
        val server = AsrServer().apply { pauseHost = "api.groq.com" }
        val questions = AtomicInteger()
        val client = server.client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                questions.incrementAndGet()
                request.reply(200, (sse("意外回答") + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream")
            }
        }.build()
        val database = "cancel-asr-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            host.configureAsr()
            val _ = store.refreshSettings().getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000) { reader.state.first { it.matchedSnapshot?.asrEligible == true } }
            val draft = ChatComposerDraft(text = "这段话什么意思？")
            reader.updateChatDraft(draft)
            reader.sendChatMessage()
            withTimeout(20_000) { server.paused.await() }
            reader.cancelTask(reader.state.value.activeSubtitleTask!!.requestId)
            val stopped = withTimeout(15_000) { reader.state.first { it.activeSubtitleTask == null && !it.waitingForChat } }
            assertEquals(draft, stopped.currentChatDraft)
            assertTrue(stopped.chatMessages.isEmpty())
            server.pauseHost = null
            reader.sendChatMessage()
            reader.confirmResume(checkNotNull(reader.state.value.resumeTranscription))
            reader.startNewConversation()
            val ready = withTimeout(20_000) { reader.state.first { it.effectiveSubtitles.isNotEmpty() } }
            assertTrue(ready.chatMessages.isEmpty())
            assertNull(ready.activeChatTask)
            assertNull(ready.pendingTranscription)
            assertEquals(0, questions.get())
        } finally {
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun asrOverviewChainCancelAndStaleAsrFailureIsolation(): Unit = runBlocking {
        val baseServer = AsrServer()
        val callLatches = ConcurrentHashMap<Call, CountDownLatch>()
        val uploadAttempt = AtomicInteger(0)
        val attempt1Started = CompletableDeferred<Unit>()
        val attempt2Started = CompletableDeferred<Unit>()

        val client = baseServer.client.newBuilder()
            .proxy(Proxy.NO_PROXY)
            .eventListener(object : EventListener() {
                override fun canceled(call: Call) {
                    callLatches[call]?.countDown()
                }
            })
            .apply {
                interceptors().add(0) { chain ->
                    val request = chain.request()
                    if (request.url.encodedPath == "/x/player/playurl") {
                        val latch = CountDownLatch(1)
                        callLatches[chain.call()] = latch
                        val n = uploadAttempt.incrementAndGet()
                        if (n == 1) attempt1Started.complete(Unit)
                        if (n == 2) attempt2Started.complete(Unit)
                        latch.await(60, TimeUnit.SECONDS)
                        throw IOException("测试转写请求已中断")
                    }
                    chain.proceed(request)
                }
            }
            .build()

        val clipKey = "bilibili|BV1mAam6tEL8|101"
        val database = "workspace-ctrl-asr-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val parentScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        var controller: ReaderWorkspaceController? = null
        try {
            host.configureAi()
            host.configureAsr()
            host.dispatch(
                "saveSettings",
                JSONArray().put(
                    JSONObject()
                        .put("autoGenerateOverview", false)
                )
            )
            val _ = store.refreshSettings().getOrThrow()
            assertEquals(clipKey, store.openVideo("BV1mAam6tEL8").getOrThrow().clipKey)

            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = parentScope,
                initialRoute = ReaderRoute(
                    input = "BV1mAam6tEL8",
                    clipKey = clipKey,
                    initialTab = READER_TAB_SUBTITLES
                )
            ).also { controller = it }

            withTimeout(10_000L) {
                activeController.state.first { it.matchedSnapshot?.clipKey == clipKey }
            }

            // Overview on subtitle-less ASR-eligible clip chains ASR first
            activeController.requestOverviewGeneration()
            withTimeout(30_000L) { attempt1Started.await() }
            val chaining = withTimeout(10_000L) {
                activeController.state.first { it.chainingAsrForOverview && it.activeSubtitleTask != null }
            }
            val firstAsrReqId = chaining.activeSubtitleTask!!.requestId

            // Cancelling ASR chain stops both ASR task and pending overview chain
            activeController.cancelAsrChainForOverview()
            withTimeout(15_000L) {
                activeController.state.first { !it.chainingAsrForOverview && it.activeSubtitleTask == null }
            }

            // Overview failure remains isolated when starting a fresh ASR attempt
            host.publish(
                ReaderEvent(
                    JSONObject()
                        .put("type", "failed")
                        .put("clipKey", clipKey)
                        .put("requestId", "overview-iso-1")
                        .put("error", "概览失败应隔离")
                )
            )
            withTimeout(10_000L) {
                activeController.state.first { it.overviewError == "概览失败应隔离" }
            }

            activeController.startSubtitleTask(SubtitleTaskKind.ASR)
            withTimeout(30_000L) { attempt2Started.await() }
            val secondState = withTimeout(10_000L) {
                activeController.state.first {
                    it.activeSubtitleTask != null && it.activeSubtitleTask!!.requestId != firstAsrReqId
                }
            }
            val secondAsrReqId = secondState.activeSubtitleTask!!.requestId

            // Late failure from stale firstAsrReqId must be ignored while secondAsrReqId progresses
            host.publish(
                ReaderEvent(
                    JSONObject()
                        .put("type", "failed")
                        .put("clipKey", clipKey)
                        .put("requestId", firstAsrReqId)
                        .put("error", "旧请求延迟失败")
                )
            )
            host.publish(
                ReaderEvent(
                    JSONObject()
                        .put("type", "progress")
                        .put("clipKey", clipKey)
                        .put("requestId", secondAsrReqId)
                        .put("message", "新转写进行中")
                        .put("fraction", 0.4)
                )
            )
            val progressed = withTimeout(10_000L) {
                activeController.state.first { it.subtitleProgress == "新转写进行中" }
            }
            assertNull(progressed.subtitleError)
            assertEquals("概览失败应隔离", progressed.overviewError)
        } finally {
            callLatches.values.forEach { it.countDown() }
            controller?.close()
            parentScope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun reopeningCachedVideoWhenOnlyTheVideoSiteIsOfflineRequiresAnExplicitOverviewRequest(): Unit = runBlocking {
        val database = "workspace-offline-${UUID.randomUUID()}.db"
        val video = "BV1mAam6tEL8"
        val requests = AtomicInteger()
        val first = ReaderHost(context, NativeStorage(context, database), NativeHttp(PublicVideoServer().client))
        try {
            first.configureAi()
            first.open(video)
        } finally {
            first.close()
        }
        val client = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.host != "service.test") throw java.net.UnknownHostException()
            requests.incrementAndGet()
            val data = sse("""{"summary":"手动生成"}""") + CHAT_DONE
            request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
        }.build()
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            assertTrue(store.refreshSettings().getOrThrow().autoGenerateOverview)
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = video))
            val restored = withTimeout(15_000) {
                reader.state.first { it.aiProviderConfigured && it.effectiveSubtitles.isNotEmpty() }
            }
            assertTrue(checkNotNull(restored.matchedSnapshot).offline)
            assertNull(restored.activeOverviewTask)
            assertEquals(0, requests.get())
            reader.requestOverviewGeneration()
            val generated = withTimeout(15_000) { reader.state.first { it.effectiveOverview != null } }
            assertEquals("手动生成", generated.effectiveOverview?.summary)
            assertEquals(1, requests.get())
        } finally {
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun openingVideoKeepsAutoOverviewVisibleUntilResultArrives(): Unit = runBlocking {
        val requested = CompletableDeferred<Unit>()
        val pipe = okio.Pipe(4096)
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                requested.complete(Unit)
                request.reply(200, headers = arrayOf("Content-Type", "text/event-stream"))
                    .newBuilder().body(pipe.source.buffer().asResponseBody("text/event-stream".toMediaType())).build()
            }
        }.build()
        val database = "workspace-auto-overview-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val _ = store.refreshSettings().getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000L) { requested.await() }
            val waiting = reader.state.value
            assertNull(waiting.effectiveOverview)
            assertTrue(waiting.effectiveSubtitles.isNotEmpty())
            assertNotNull("自动总结请求已发出，页面应显示进度", waiting.activeOverviewTask)
            pipe.sink.buffer().use { stream ->
                val analysis = """{"hasConclusion":true,"summary":"电池续航测试","chapters":[{"timestampSeconds":0,"title":"续航","summary":"续航十小时"}]}"""
                stream.writeUtf8(sse(analysis)).flush()
                val preview = withTimeout(15_000L) {
                    reader.overviewStream.first { it?.partialChapters?.singleOrNull()?.summary == "续航十小时" }
                }
                assertEquals(reader.state.value.activeOverviewTask?.requestId, preview!!.requestId)
                assertTrue(preview.hasConclusion)
                assertEquals("电池续航测试", preview.partialText)
                stream.writeUtf8(CHAT_DONE)
            }
            val done = withTimeout(15_000L) {
                reader.state.first { it.effectiveOverview != null && it.activeOverviewTask == null }
            }
            assertEquals("电池续航测试", done.effectiveOverview!!.summary)
            assertTrue(done.effectiveOverview.hasConclusion)
        } finally {
            pipe.cancel()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun addingMissingKeyGeneratesOverviewAndFollowUpKeepsVisibleChaptersAfterCacheClear(): Unit = runBlocking {
        val responses = ArrayDeque(
            listOf(
                """{"summary":"本期讨论电池。","chapters":[{"timestampSeconds":0,"title":"续航","summary":"续航十小时"}],"questions":["如何测试？","耗电多少？","充电多快？"]}""",
                """续航十小时。<bs-questions>["如何省电？","用的什么电池？","使用环境如何？"]"""
            )
        )
        val requests = mutableListOf<String>()
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                val buffer = okio.Buffer()
                request.body!!.writeTo(buffer)
                requests.add(buffer.readUtf8())
                request.reply(200, (sse(responses.removeFirst()) + CHAT_DONE).toByteArray(), "Content-Type", "text/event-stream")
            }
        }.build()
        val database = "workspace-summary-" + UUID.randomUUID() + ".db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            val provider = ProviderInput(
                id = "mock", name = "Mock", baseUrl = "https://service.test/v1",
                protocol = "openai", models = listOf("mock-model")
            )
            val missingKey = store.saveProviders(ProviderFamily.AI, listOf(provider)).getOrThrow().single()
            assertFalse(missingKey.hasSavedKey)
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000L) {
                reader.state.first { !it.aiProviderConfigured && it.effectiveSubtitles.isNotEmpty() }
            }
            val configured = store.saveProviders(
                ProviderFamily.AI, listOf(provider.copy(apiKey = "fixture"))
            ).getOrThrow().single()
            assertTrue(configured.hasSavedKey)
            val initial = withTimeout(15_000L) { reader.state.first { it.effectiveOverview != null } }
            assertEquals(READER_TAB_CHAT, initial.session.activeTab)
            assertEquals(listOf("如何测试？", "耗电多少？", "充电多快？"), initial.effectiveOverview!!.questions)
            assertEquals(0L, store.clearDerivedCache().getOrThrow())
            reader.sendChatMessage(quickPromptOverride = "展开第一段")
            val answered = withTimeout(15_000L) {
                reader.state.first { it.chatMessages.lastOrNull()?.role == "assistant" }
            }
            assertEquals(2, requests.size)
            val first = initial.effectiveOverview.chapters.first()
            assertEquals("开场", first.title)
            assertEquals("续航十小时", first.summary)
            assertTrue(requests.last().contains("第1段 0:00 开场 续航十小时"))
            val answer = answered.chatMessages.last()
            assertEquals("续航十小时。", answer.content)
            assertEquals(listOf("如何省电？", "用的什么电池？", "使用环境如何？"), answer.questions)
            reader.close()
        } finally {
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun twoWindowsShareSavedDraftAndOnlyOneCanStartTheSameTurn(): Unit = runBlocking {
        val server = CompactionServer()
        val database = "chat-windows-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(server.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val _ = store.updateSettings(JSONObject().put("autoGenerateOverview", false)).getOrThrow()
            val video = store.openVideo("BV1mAam6tEL8").getOrThrow()
            store.saveConversation(compactionRecord(video.clipKey, "已有消息")).getOrThrow()
            val route = ReaderRoute(input = video.clip.url, clipKey = video.clipKey, conversationId = "conv-1")
            val main = ReaderWorkspaceController(store, scope, route)
            val share = ReaderWorkspaceController(store, scope, route)
            withTimeout(15_000) {
                main.state.first { it.chatMessages.size == 6 }
                share.state.first { it.chatMessages.size == 6 }
                val draft = ChatComposerDraft(text = "主窗口正在编辑")
                main.updateChatDraft(draft)
                share.state.first { it.currentChatDraft == draft }
                share.sendChatMessage()
                val next = ChatComposerDraft(text = "第二条未发送草稿")
                main.updateChatDraft(next)
                main.sendChatMessage()
                assertNull(main.state.value.activeChatTask)
                assertEquals(next, main.state.value.currentChatDraft)
                share.state.first { it.chatMessages.size == 8 && it.currentChatDraft == next }
                main.state.first { it.chatMessages.size == 8 && it.currentChatDraft == next }
                assertTrue(server.requests.single().contains(draft.text))
                main.startNewConversation()
                main.updateChatDraft(ChatComposerDraft(text = "新建会话只在当前窗口"))
                assertEquals(next, share.state.value.currentChatDraft)
            }
        } finally {
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun reopeningFollowsLiveTurnUnlessHistoryWasExplicitlySelected(): Unit = runBlocking {
        val pipe = okio.Pipe(4096)
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host == "service.test") pipe.chatStream(request) else chain.proceed(request)
            }
        }.build()
        val database = "workspace-reopen-" + UUID.randomUUID() + ".db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val _ = store.updateSettings(JSONObject().put("autoGenerateOverview", false)).getOrThrow()
            val video = store.openVideo("BV1mAam6tEL8").getOrThrow()
            store.saveConversation(
                JSONObject()
                    .put("id", "conv-previous")
                    .put("kind", "chat")
                    .put("contextKey", video.clipKey)
                    .put("isVideoContext", true)
                    .put("title", "上一次对话")
                    .put("createdAt", 1700000000000L)
                    .put("updatedAt", 1700000000000L)
                    .put("messages", JSONArray("""[{"role":"user","content":"上次的问题"}]"""))
            ).getOrThrow()
            store.startTask(chat(video.clipKey)).getOrThrow()
            val route = ReaderRoute(input = video.clip.url, clipKey = video.clipKey)
            val reader = ReaderWorkspaceController(store, scope, route)
            withTimeout(15_000L) { reader.chatStream.first { it?.partialText == "部分回答" } }
            assertEquals("conv-1", reader.state.value.session.conversationId)
            reader.bindRoute(route.copy(conversationId = "conv-previous"))
            val previous = withTimeout(10_000L) {
                reader.state.first { it.conversationReady && it.session.conversationId == "conv-previous" }
            }
            assertEquals("上次的问题", previous.chatMessages.single().content)
            assertNull(previous.activeChatTask)
            assertNull(reader.chatStream.value)
            reader.bindRoute(route)
            assertEquals("部分回答", reader.chatStream.value?.partialText)
            reader.bindRoute(route.copy(conversationId = "conv-missing"))
            val missing = withTimeout(10_000L) { reader.state.first { it.session.isNewConversation } }
            assertTrue(missing.conversationReady)
            assertEquals("", missing.session.conversationId)
            reader.close()
        } finally {
            pipe.cancel()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun concurrentVideoTopicsRestoreDraftAndPreviewWithoutTakingFocusOnCompletion(): Unit = runBlocking {
        val first = okio.Pipe(4096)
        val second = okio.Pipe(4096)
        val calls = AtomicInteger()
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                val pipe = if (calls.incrementAndGet() == 1) first else second
                pipe.chatStream(request)
            }
        }.build()
        val database = "workspace-topics-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val _ = store.updateSettings(JSONObject().put("autoGenerateOverview", false)).getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(30_000L) {
                reader.state.first { it.effectiveSubtitles.isNotEmpty() && it.conversationReady }
                reader.sendChatMessage(quickPromptOverride = "甲的问题")
                val a = checkNotNull(reader.chatStream.first { it?.partialText == "部分回答" })
                val topicA = checkNotNull(a.conversationId)
                val draftA = ChatComposerDraft(text = "准备追问甲")
                reader.updateChatDraft(draftA)
                reader.startNewConversation(switchToChatTab = true)
                assertNull(reader.state.value.activeChatTask)
                assertNull(reader.chatStream.value)
                reader.sendChatMessage(quickPromptOverride = "乙的问题")
                val b = checkNotNull(reader.chatStream.first { it?.partialText == "部分回答" })
                val topicB = checkNotNull(b.conversationId)
                assertTrue(topicA != topicB)
                val draftB = ChatComposerDraft(text = "准备追问乙")
                reader.updateChatDraft(draftB)
                val clipKey = reader.state.value.session.clipKey
                assertNull(store.activeChatPreview(clipKey))
                reader.selectConversation(topicA)
                val resumed = reader.state.first { it.conversationReady && it.session.conversationId == topicA }
                assertEquals(draftA, resumed.currentChatDraft)
                assertEquals("甲的问题", resumed.chatMessages.single().content)
                assertEquals(a.requestId, resumed.activeChatTask?.requestId)
                assertEquals("部分回答", reader.chatStream.value?.partialText)

                second.sink.buffer().use { it.writeUtf8(sse("乙") + CHAT_DONE) }
                val stayed = reader.state.first { ui ->
                    ui.conversations.any { it.id == topicB && it.messageCount == 2 }
                }
                assertEquals(topicA, stayed.session.conversationId)
                assertEquals(a.requestId, stayed.activeChatTask?.requestId)
                assertEquals("部分回答", reader.chatStream.value?.partialText)
                reader.selectConversation(topicB)
                val finished = reader.state.first { it.chatMessages.lastOrNull()?.role == "assistant" }
                assertEquals("部分回答乙", finished.chatMessages.last().content)
                assertEquals(draftB, finished.currentChatDraft)
                assertNull(finished.activeChatTask)
                reader.selectConversation(topicA)
                reader.state.first { it.conversationReady && it.session.conversationId == topicA }
                first.sink.buffer().use { it.writeUtf8(sse("甲") + CHAT_DONE) }
                val done = reader.state.first { it.chatMessages.lastOrNull()?.role == "assistant" }
                assertEquals("部分回答甲", done.chatMessages.last().content)
                assertEquals(draftA, done.currentChatDraft)
                assertEquals(2, calls.get())
            }
            reader.close()
        } finally {
            first.cancel()
            second.cancel()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun followUpsSteerAfterToolsAndRespectEditOrderAndUnsentDraft(): Unit = runBlocking {
        val requested = CompletableDeferred<Unit>()
        val pipe = okio.Pipe(4096)
        val responses = ArrayDeque(listOf("补充后的回答", "独立回答", "末条回答"))
        val bodies = java.util.concurrent.CopyOnWriteArrayList<String>()
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                when (request.url.host) {
                    "service.test" -> {
                        val buffer = okio.Buffer()
                        request.body!!.writeTo(buffer)
                        bodies.add(buffer.readUtf8())
                        if (requested.complete(Unit)) {
                            request.reply(200, headers = arrayOf("Content-Type", "text/event-stream"))
                                .newBuilder().body(pipe.source.buffer().asResponseBody("text/event-stream".toMediaType())).build()
                        } else {
                            val data = sse(responses.removeFirst()) + CHAT_DONE
                            request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
                        }
                    }
                    "search.test" -> request.reply(200, """{"results":[]}""".toByteArray(), "Content-Type", "application/json")
                    else -> chain.proceed(request)
                }
            }
        }.build()
        val database = "workspace-follow-ups-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val search = JSONObject("""
                {"id":"search","name":"Search","presetId":"tavily","type":"tavily",
                 "baseUrl":"https://search.test","enabled":true,"apiKey":"fixture"}
            """)
            host.dispatch("saveProviders", JSONArray().put("search").put(JSONArray().put(search)))
            val _ = store.updateSettings(
                JSONObject().put("autoGenerateOverview", false).put("activeSearchProviderId", "search")
            ).getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000L) { reader.state.first { it.effectiveSubtitles.isNotEmpty() && it.conversationReady } }
            reader.updateChatDraft(ChatComposerDraft(text = "查一下资料"))
            reader.sendChatMessage()
            withTimeout(15_000L) { requested.await() }
            reader.updateChatDraft(ChatComposerDraft(text = "待修改"))
            val actions = checkNotNull(reader.followUpActions())
            actions.submit(false)
            reader.updateChatDraft(ChatComposerDraft(text = "补充限定条件"))
            actions.submit(true)
            reader.updateChatDraft(ChatComposerDraft(text = "另一个问题"))
            actions.submit(false)
            assertFalse(reader.state.value.currentChatDraft.hasPayload)
            reader.updateChatDraft(ChatComposerDraft(text = "保留未发草稿"))
            actions.startEditing(actions.items.last())
            actions.startEditing(actions.items.first())
            val first = actions.items.first()
            val editor = checkNotNull(first.editing)
            editor.setTextAndPlaceCursorAtEnd("  ")
            assertFalse(actions.canSaveEdit(first))
            editor.setTextAndPlaceCursorAtEnd("已修改的问题")
            assertTrue(actions.canSaveEdit(first))
            actions.saveEdit(first)
            pipe.sink.buffer().use { stream ->
                stream.writeUtf8("""data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"search1","type":"function","function":{"name":"web_search","arguments":"{\"query\":\"资料\"}"}}]}}]}""" + "\n\n")
                stream.writeUtf8("""data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}""" + "\n\ndata: [DONE]\n\n")
            }
            withTimeout(20_000L) {
                reader.state.first { it.activeChatTask == null && it.chatMessages.lastOrNull()?.content == "独立回答" }
            }
            assertEquals(3, bodies.size)
            actions.cancelEdit(actions.items.single())
            val done = withTimeout(20_000L) {
                reader.state.first { it.activeChatTask == null && it.chatMessages.lastOrNull()?.content == "末条回答" }
            }
            assertEquals(4, bodies.size)
            assertTrue(bodies[1].contains("补充限定条件"))
            assertFalse(bodies[1].contains("已修改的问题"))
            assertTrue(bodies[2].contains("已修改的问题"))
            assertFalse(bodies[2].contains("另一个问题"))
            assertTrue(bodies[3].contains("另一个问题"))
            assertEquals(
                listOf("查一下资料", "补充限定条件", "已修改的问题", "另一个问题"),
                done.chatMessages.filter { it.role == "user" }.map { it.content }
            )
            assertEquals("保留未发草稿", done.currentChatDraft.text)
            assertTrue(actions.items.isEmpty())
            reader.close()
        } finally {
            pipe.cancel()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun followUpsBatchCompatibleSteersBeforeWaitingQuestionsWhenNoToolsRun(): Unit = runBlocking {
        val pipe = okio.Pipe(4096)
        val replies = ArrayDeque(listOf("补充回复", "排队回复"))
        val bodies = java.util.concurrent.CopyOnWriteArrayList<String>()
        val client = PublicVideoServer().client.newBuilder().apply {
            interceptors().add(0) { chain ->
                val request = chain.request()
                if (request.url.host != "service.test") return@add chain.proceed(request)
                val buffer = okio.Buffer()
                request.body!!.writeTo(buffer)
                bodies.add(buffer.readUtf8())
                if (bodies.size == 1) return@add pipe.chatStream(request)
                val data = sse(replies.removeFirst()) + CHAT_DONE
                request.reply(200, data.toByteArray(), "Content-Type", "text/event-stream")
            }
        }.build()
        val database = "workspace-steers-${UUID.randomUUID()}.db"
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val scope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        try {
            host.configureAi()
            val _ = store.updateSettings(JSONObject().put("autoGenerateOverview", false)).getOrThrow()
            val reader = ReaderWorkspaceController(store, scope, ReaderRoute(input = "BV1mAam6tEL8"))
            withTimeout(15_000L) { reader.state.first { it.effectiveSubtitles.isNotEmpty() && it.conversationReady } }
            reader.updateChatDraft(ChatComposerDraft(text = "第一问"))
            reader.sendChatMessage()
            withTimeout(15_000L) { reader.chatStream.first { it?.partialText == "部分回答" } }
            val actions = checkNotNull(reader.followUpActions())
            reader.updateChatDraft(ChatComposerDraft(text = "撤回的问题"))
            actions.submit(false)
            actions.remove(actions.items.single())
            reader.updateChatDraft(ChatComposerDraft(text = "排队提问"))
            actions.submit(false)
            reader.updateChatDraft(ChatComposerDraft(text = "补充甲"))
            actions.submit(false)
            actions.steer(actions.items.last())
            reader.updateChatDraft(ChatComposerDraft(text = "补充乙"))
            actions.submit(true)
            pipe.sink.buffer().use { it.writeUtf8(CHAT_DONE) }
            val done = withTimeout(20_000L) {
                reader.state.first { it.activeChatTask == null && it.chatMessages.lastOrNull()?.content == "排队回复" }
            }
            assertEquals(3, bodies.size)
            assertTrue(bodies[1].contains("补充甲"))
            assertTrue(bodies[1].contains("补充乙"))
            assertFalse(bodies[1].contains("排队提问"))
            assertEquals(
                listOf("第一问", "部分回答", "补充甲", "补充乙", "补充回复", "排队提问", "排队回复"),
                done.chatMessages.map { it.content }
            )
            reader.close()
        } finally {
            pipe.cancel()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun chatEditRegenerateTruncationAndCostGuardRetry(): Unit = runBlocking {
        val aiCalls = AtomicInteger(0)
        val server = PublicVideoServer()
        val client = server.client.newBuilder()
            .proxy(Proxy.NO_PROXY)
            .apply {
                interceptors().add(0) { chain ->
                    val request = chain.request()
                    if (request.url.host == "service.test") {
                        when (aiCalls.incrementAndGet()) {
                            1 -> request.reply(200, "${sse("重写后的第二答")}$CHAT_DONE".toByteArray(), "Content-Type", "text/event-stream")
                            2 -> request.reply(200, "${sse("重生成后的第一答")}$CHAT_DONE".toByteArray(), "Content-Type", "text/event-stream")
                            3 -> request.reply(401, """{"error":{"message":"认证失败"}}""".toByteArray())
                            else -> request.reply(200, "${sse("费用确认后的回答")}$CHAT_DONE".toByteArray(), "Content-Type", "text/event-stream")
                        }
                    } else {
                        chain.proceed(request)
                    }
                }
            }
            .build()
        val database = "workspace-ctrl-chat-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val parentScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        var controller: ReaderWorkspaceController? = null
        try {
            host.configureAi()
            host.dispatch("saveSettings", JSONArray().put(JSONObject().put("autoGenerateOverview", false)))
            val _ = store.refreshSettings().getOrThrow()
            val snap = store.openVideo("BV1mAam6tEL8").getOrThrow()
            val messagesJson = JSONArray()
                .put(JSONObject().put("id", "u1").put("role", "user").put("content", "第一问"))
                .put(JSONObject().put("id", "a1").put("role", "assistant").put("content", "第一答"))
                .put(JSONObject().put("id", "u2").put("role", "user").put("content", "第二问"))
                .put(JSONObject().put("id", "a2").put("role", "assistant").put("content", "第二答"))
            store.saveConversation(
                JSONObject()
                    .put("id", "conv-edit-1")
                    .put("kind", "chat")
                    .put("contextKey", snap.clipKey)
                    .put("isVideoContext", true)
                    .put("title", "测试对话")
                    .put("createdAt", 1700000000000L)
                    .put("updatedAt", 1700000000000L)
                    .put("messages", messagesJson)
            ).getOrThrow()

            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = parentScope,
                initialRoute = ReaderRoute(
                    input = snap.clip.url,
                    clipKey = snap.clipKey,
                    initialTab = READER_TAB_CHAT,
                    conversationId = "conv-edit-1"
                )
            ).also { controller = it }

            activeController.sendChatMessage(quickPromptOverride = "历史尚未载入")
            val loaded = withTimeout(10_000L) {
                activeController.state.first { it.chatMessages.size == 4 }
            }
            assertEquals(0, aiCalls.get())
            assertTrue(loaded.conversationReady)
            val secondUser = loaded.chatMessages[2]
            activeController.editAndResendChatMessage(secondUser, "修改后的第二问")

            val editedDone = withTimeout(15_000L) {
                activeController.state.first {
                    it.activeChatTask == null &&
                        it.chatMessages.size == 4 &&
                        it.chatMessages[2].content == "修改后的第二问" &&
                        it.chatMessages[3].content == "重写后的第二答"
                }
            }
            assertEquals("第一问", editedDone.chatMessages[0].content)
            assertEquals("第一答", editedDone.chatMessages[1].content)

            // Regenerate from a1 truncates back to u1 and regenerates assistant reply
            val firstAssistant = editedDone.chatMessages[1]
            activeController.regenerateAssistantMessage(firstAssistant)
            val regenerated = withTimeout(15_000L) {
                activeController.state.first {
                    it.activeChatTask == null &&
                        it.chatMessages.size == 2 &&
                        it.chatMessages[0].content == "第一问" &&
                        it.chatMessages[1].content == "重生成后的第一答"
                }
            }
            assertEquals(2, regenerated.chatMessages.size)

            activeController.editAndResendChatMessage(regenerated.chatMessages.first(), "未提交的修改")
            val failed = withTimeout(15_000L) {
                activeController.state.first { it.activeChatTask == null && it.chatError != null }
            }
            assertEquals(regenerated.chatMessages, failed.chatMessages)
            val restored = checkNotNull(store.loadConversation("conv-edit-1", snap.clipKey).getOrThrow()).getJSONArray("messages")
            assertEquals("第一问", restored.getJSONObject(0).getString("content"))
            assertEquals("重生成后的第一答", restored.getJSONObject(1).getString("content"))

            val _ = store.updateSettings(JSONObject().put("enableCostGuard", true)).getOrThrow()
            activeController.editAndResendChatMessage(regenerated.chatMessages.first(), "x".repeat(200_000))
            val guarded = withTimeout(10_000L) {
                activeController.state.first { it.chatCostGuardMessage != null }
            }
            assertNotNull(guarded.chatCostGuardMessage)
            assertNull(guarded.chatError)

            activeController.confirmChatCostGuard()
            val retried = withTimeout(15_000L) {
                activeController.state.first {
                    it.chatCostGuardMessage == null &&
                        it.activeChatTask == null &&
                        it.chatMessages.lastOrNull()?.content == "费用确认后的回答"
                }
            }
            assertNull(retried.chatError)

            // Starting a new conversation clears messages and sets isNewConversation
            activeController.startNewConversation(switchToChatTab = true)
            assertTrue(activeController.state.value.chatMessages.isEmpty())
            assertEquals("", activeController.state.value.session.conversationId)
            assertTrue(activeController.state.value.session.isNewConversation)
        } finally {
            controller?.close()
            parentScope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun switchingVideoKeepsChatDraftScopedToOriginalClip(): Unit = runBlocking {
        val server = PublicVideoServer()
        val database = "workspace-ctrl-chat-clip-${UUID.randomUUID()}.db"
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage = storage, http = NativeHttp(server.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        val parentScope = CoroutineScope(SupervisorJob() + coroutineContext.minusKey(Job))
        val clipKeyP1 = "bilibili|BV1mAam6tEL8|101"
        val clipKeyP2 = "bilibili|BV1mAam6tEL8|102"
        var controller: ReaderWorkspaceController? = null
        try {
            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = parentScope,
                initialRoute = ReaderRoute(
                    input = "https://www.bilibili.com/video/BV1mAam6tEL8?p=1",
                    initialTab = READER_TAB_SUBTITLES
                )
            ).also { controller = it }

            val loadedP1 = withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == clipKeyP1 &&
                        it.matchedSnapshot.pages.size >= 2
                }
            }
            val page1 = loadedP1.matchedSnapshot!!.pages[0]
            val page2 = loadedP1.matchedSnapshot.pages[1]

            activeController.updateChatDraft(ChatComposerDraft(text = "保留第一集的问题"))
            assertEquals(clipKeyP2, store.openVideo(page2.input).getOrThrow().clipKey)
            assertEquals(clipKeyP2, store.snapshot.value?.clipKey)
            activeController.resumeVideo()
            withTimeout(15_000L) { store.snapshot.first { it?.clipKey == clipKeyP1 } }
            assertEquals(clipKeyP1, activeController.state.value.matchedSnapshot?.clipKey)
            assertEquals("保留第一集的问题", activeController.state.value.currentChatDraft.text)

            activeController.selectVideoPage(page2)

            val loadedP2 = withTimeout(15_000L) {
                activeController.state.first { it.matchedSnapshot?.clipKey == clipKeyP2 }
            }
            assertTrue(loadedP2.currentChatDraft.text.isEmpty())
            activeController.selectVideoPage(page1)
            val returnedP1 = withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == clipKeyP1
                }
            }
            assertEquals("保留第一集的问题", returnedP1.currentChatDraft.text)

            activeController.bindRoute(
                ReaderRoute(
                    input = "https://www.bilibili.com/video/BV1mAam6tEL8?p=2",
                    clipKey = clipKeyP2,
                    initialTab = READER_TAB_SUBTITLES
                )
            )
            val routeSwitchedP2 = withTimeout(15_000L) {
                activeController.state.first { it.matchedSnapshot?.clipKey == clipKeyP2 }
            }
            assertTrue(routeSwitchedP2.currentChatDraft.text.isEmpty())

            activeController.bindRoute(
                ReaderRoute(
                    input = "https://www.bilibili.com/video/BV1mAam6tEL8?p=1",
                    clipKey = clipKeyP1,
                    initialTab = READER_TAB_SUBTITLES
                )
            )
            val persistedP1 = withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == clipKeyP1
                }
            }
            assertEquals("保留第一集的问题", persistedP1.currentChatDraft.text)
        } finally {
            controller?.close()
            parentScope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }
}
