package com.biliscript.android

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.SubtitleExporter
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.reader.READER_TAB_SUBTITLES
import com.biliscript.android.ui.reader.ReaderWorkspaceController
import com.biliscript.android.ui.reader.ReaderWorkspaceUiState
import com.biliscript.android.ui.reader.SubtitlePanel
import com.biliscript.android.ui.theme.BiliScriptTheme
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

private const val RETRANSLATION_VIDEO = "BV1mAam6tEL8"
private const val RETRANSLATION_CLIP_KEY = "bilibili|$RETRANSLATION_VIDEO|101"

private class TranslationFixture(private val texts: List<String>) {
    private val base = PublicVideoServer()
    val translationReads = AtomicInteger()
    @Volatile var pauseAt: Int = -1
    @Volatile var failFrom: Int = -1
    val started = CompletableDeferred<Unit>()
    val release = CountDownLatch(1)

    val client: OkHttpClient = base.client.newBuilder().apply {
        interceptors().add(0) { chain ->
            val request = chain.request()
            if (request.url.host != "index-translate.bilibili.com") return@add chain.proceed(request)
            val index = translationReads.incrementAndGet()
            if (index == pauseAt) {
                started.complete(Unit)
                check(release.await(15, TimeUnit.SECONDS)) { "等待测试释放翻译请求超时" }
            }
            if (failFrom > 0 && index >= failFrom) {
                request.reply(
                    401,
                    """{"error":{"message":"翻译服务认证失败"}}""".toByteArray(),
                    "Content-Type",
                    "application/json"
                )
            } else {
                val text = texts.getOrElse(index - 1) { texts.last() }
                val translation = JSONArray()
                    .put(JSONObject().put("id", "0").put("translation", text))
                    .toString()
                val delta = JSONObject().put(
                    "choices",
                    JSONArray().put(JSONObject().put("delta", JSONObject().put("content", translation)))
                )
                request.reply(
                    200,
                    "data: $delta\n\ndata: [DONE]\n\n".toByteArray(),
                    "Content-Type",
                    "text/event-stream"
                )
            }
        }
    }.build()
}

@RunWith(AndroidJUnit4::class)
class SubtitleRetranslationTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun deleteDatabaseAndKey(database: String) {
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    private fun displayedText(state: ReaderWorkspaceUiState): String {
        val showingTranslation = state.showTranslatedSubtitles &&
            state.effectiveSecondary.any { it.content.isNotBlank() }
        val cues = if (showingTranslation) state.effectiveSecondary else state.effectiveSubtitles
        val prefix = if (showingTranslation) "T:" else "O:"
        return prefix + cues.firstOrNull()?.content.orEmpty()
    }

    @Test
    fun targetLanguageSwitchKeepsOldTranslationVisibleUntilNewReady() = runBlocking {
        val fixture = TranslationFixture(listOf("Translated one.", "Japanese one.")).apply { pauseAt = 2 }
        val database = "subtitle-retranslate-target-${UUID.randomUUID()}.db"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val timelineScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val timeline = CopyOnWriteArrayList<String>()
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(fixture.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        var controller: ReaderWorkspaceController? = null
        var timelineJob: Job? = null
        try {
            val _ = store.updateSettings(JSONObject().put("readerBilingualTargetLang", "en")).getOrThrow()
            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = scope,
                initialRoute = ReaderRoute(input = RETRANSLATION_VIDEO, initialTab = READER_TAB_SUBTITLES)
            ).also { controller = it }
            withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == RETRANSLATION_CLIP_KEY &&
                        it.effectiveSubtitles.isNotEmpty() &&
                        it.settings.readerBilingualTargetLang == "en" &&
                        it.languageView?.effectiveTarget == "en"
                }
            }
            activeController.toggleSubtitleTranslation()
            withTimeout(15_000L) {
                activeController.state.first {
                    it.showTranslatedSubtitles &&
                        it.activeTranslationTask == null &&
                        it.effectiveSecondary.any { cue -> cue.content == "Translated one." }
                }
            }
            assertEquals(1, fixture.translationReads.get())

            val exporter = SubtitleExporter(host, true, true)
            composeRule.setContent {
                val ui by activeController.state.collectAsState()
                val snapshot = ui.matchedSnapshot
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    if (snapshot != null) {
                        SubtitlePanel(
                            exporter = exporter,
                            clip = snapshot.clip,
                            cues = ui.effectiveSubtitles,
                            secondaryCues = ui.effectiveSecondary,
                            subtitleLoading = ui.subtitleLoading,
                            activeSubtitleTask = ui.activeSubtitleTask,
                            subtitleProgress = ui.subtitleProgress,
                            searchQuery = ui.subtitleSearchQuery,
                            onSearchQueryChange = {},
                            onSelectTrack = {},
                            onCancelTask = {},
                            onJumpToBilibili = {},
                            onOpenAuthLogin = {},
                            onRequestFullSheet = {},
                            secondaryLang = ui.secondaryLang,
                            showTranslatedSubtitles = ui.showTranslatedSubtitles,
                            languageView = ui.languageView,
                            activeTranslationTask = ui.activeTranslationTask,
                            translationError = ui.translationError,
                            highlights = ui.highlights,
                            onToggleTranslation = activeController::toggleSubtitleTranslation,
                            onSelectTargetLanguage = activeController::selectTargetLanguage,
                            onStartSubtitleTask = {},
                            onSaveHighlights = {},
                            onQuoteToChat = {}
                        )
                    }
                }
            }
            composeRule.waitUntil(5_000L) {
                composeRule.onAllNodesWithText("Translated one.").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("公开字幕").assertDoesNotExist()

            timelineJob = timelineScope.launch {
                activeController.state.collect { state ->
                    val text = displayedText(state)
                    if (timeline.lastOrNull() != text) timeline.add(text)
                }
            }
            timeline.clear()
            activeController.selectTargetLanguage("ja")
            withTimeout(15_000L) {
                activeController.state.first {
                    it.settings.readerBilingualTargetLang == "ja" &&
                        it.activeTranslationTask != null
                }
            }
            fixture.started.await()
            val mid = activeController.state.value
            assertTrue(mid.showTranslatedSubtitles)
            assertNotNull(mid.activeTranslationTask)
            assertEquals("Translated one.", mid.effectiveSecondary.single().content)
            composeRule.waitForIdle()
            composeRule.onNodeWithText("Translated one.").assertIsDisplayed()
            composeRule.onNodeWithText("公开字幕").assertDoesNotExist()
            composeRule.onNodeWithText("Japanese one.").assertDoesNotExist()
            assertFalse("切换目标语言期间出现原文中间态：$timeline", timeline.contains("O:公开字幕"))

            fixture.release.countDown()
            withTimeout(15_000L) {
                activeController.state.first {
                    it.activeTranslationTask == null &&
                        it.showTranslatedSubtitles &&
                        it.settings.readerBilingualTargetLang == "ja" &&
                        it.languageView?.effectiveTarget == "ja" &&
                        it.effectiveSecondary.any { cue -> cue.content == "Japanese one." }
                }
            }
            composeRule.waitUntil(5_000L) {
                composeRule.onAllNodesWithText("Japanese one.").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("Translated one.").assertDoesNotExist()
            composeRule.onNodeWithText("公开字幕").assertDoesNotExist()
            assertFalse("翻译完成后时间线出现原文中间态：$timeline", timeline.contains("O:公开字幕"))
            val oldIndex = timeline.indexOf("T:Translated one.")
            val newIndex = timeline.indexOf("T:Japanese one.")
            assertTrue("时间线缺少旧译文到新译文的切换：$timeline", oldIndex >= 0 && newIndex > oldIndex)

            activeController.toggleSubtitleTranslation()
            withTimeout(5_000L) { activeController.state.first { !it.showTranslatedSubtitles } }
            composeRule.waitUntil(5_000L) {
                composeRule.onAllNodesWithText("公开字幕").fetchSemanticsNodes().isNotEmpty()
            }
            composeRule.onNodeWithText("Japanese one.").assertDoesNotExist()
            activeController.toggleSubtitleTranslation()
            withTimeout(5_000L) { activeController.state.first { it.showTranslatedSubtitles } }
            composeRule.waitUntil(5_000L) {
                composeRule.onAllNodesWithText("Japanese one.").fetchSemanticsNodes().isNotEmpty()
            }
            assertEquals(2, fixture.translationReads.get())
            composeRule.waitForIdle()
        } finally {
            fixture.release.countDown()
            timelineJob?.cancel()
            timelineScope.cancel()
            controller?.close()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun providerModelChangeRetranslatesWithoutOriginalFlash() = runBlocking {
        val fixture = TranslationFixture(listOf("First translation", "Second translation")).apply { pauseAt = 2 }
        val database = "subtitle-retranslate-provider-${UUID.randomUUID()}.db"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val timelineScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val timeline = CopyOnWriteArrayList<String>()
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(fixture.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        var controller: ReaderWorkspaceController? = null
        var timelineJob: Job? = null
        try {
            val _ = store.updateSettings(JSONObject().put("readerBilingualTargetLang", "ja")).getOrThrow()
            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = scope,
                initialRoute = ReaderRoute(input = RETRANSLATION_VIDEO, initialTab = READER_TAB_SUBTITLES)
            ).also { controller = it }
            withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == RETRANSLATION_CLIP_KEY &&
                        it.effectiveSubtitles.isNotEmpty() &&
                        it.settings.readerBilingualTargetLang == "ja" &&
                        it.languageView?.effectiveTarget == "ja"
                }
            }
            activeController.toggleSubtitleTranslation()
            withTimeout(15_000L) {
                activeController.state.first {
                    it.showTranslatedSubtitles &&
                        it.activeTranslationTask == null &&
                        it.effectiveSecondary.any { cue -> cue.content == "First translation" }
                }
            }
            timelineJob = timelineScope.launch {
                activeController.state.collect { state ->
                    val text = displayedText(state)
                    if (timeline.lastOrNull() != text) timeline.add(text)
                }
            }
            timeline.clear()
            val currentModel = store.settings.value.subtitleTranslateModel
            val nextModel = if (currentModel == "Index-Translate-9B") "Index-Translate-2B" else "Index-Translate-9B"
            val updated = store.updateSettings(
                JSONObject()
                    .put("subtitleTranslateProviderId", store.settings.value.options.indexTranslateProviderId)
                    .put("subtitleTranslateModel", nextModel)
            ).getOrThrow()
            assertEquals(nextModel, updated.subtitleTranslateModel)
            withTimeout(15_000L) {
                activeController.state.first {
                    it.settings.subtitleTranslateModel == nextModel &&
                        it.activeTranslationTask != null
                }
            }
            fixture.started.await()
            val mid = activeController.state.value
            assertTrue(mid.showTranslatedSubtitles)
            assertNotNull(mid.activeTranslationTask)
            assertEquals("First translation", mid.effectiveSecondary.single().content)
            assertTrue(
                "设置变更应清除快照中的旧译文",
                store.snapshot.value?.secondaryBody?.isEmpty() == true
            )
            assertFalse("供应商/模型变更重译期间出现原文中间态：$timeline", timeline.contains("O:公开字幕"))

            fixture.release.countDown()
            withTimeout(15_000L) {
                activeController.state.first {
                    it.activeTranslationTask == null &&
                        it.showTranslatedSubtitles &&
                        it.settings.subtitleTranslateModel == nextModel &&
                        it.effectiveSecondary.any { cue -> cue.content == "Second translation" }
                }
            }
            assertFalse("供应商/模型重译完成后出现原文中间态：$timeline", timeline.contains("O:公开字幕"))
            val oldIndex = timeline.indexOf("T:First translation")
            val newIndex = timeline.indexOf("T:Second translation")
            assertTrue("时间线缺少旧译文到新译文的切换：$timeline", oldIndex >= 0 && newIndex > oldIndex)
            assertEquals(2, fixture.translationReads.get())
        } finally {
            fixture.release.countDown()
            timelineJob?.cancel()
            timelineScope.cancel()
            controller?.close()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }

    @Test
    fun retranslationFailureRevertsToOriginalAndKeepsError() = runBlocking {
        val fixture = TranslationFixture(listOf("First translation")).apply { failFrom = 2 }
        val database = "subtitle-retranslate-failure-${UUID.randomUUID()}.db"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val host = ReaderHost(context, NativeStorage(context, database), NativeHttp(fixture.client))
        val store = ReaderStore(context, host, UiBootstrapPrefs(context))
        var controller: ReaderWorkspaceController? = null
        try {
            val _ = store.updateSettings(JSONObject().put("readerBilingualTargetLang", "ja")).getOrThrow()
            val activeController = ReaderWorkspaceController(
                store = store,
                parentScope = scope,
                initialRoute = ReaderRoute(input = RETRANSLATION_VIDEO, initialTab = READER_TAB_SUBTITLES)
            ).also { controller = it }
            withTimeout(15_000L) {
                activeController.state.first {
                    it.matchedSnapshot?.clipKey == RETRANSLATION_CLIP_KEY &&
                        it.effectiveSubtitles.isNotEmpty() &&
                        it.settings.readerBilingualTargetLang == "ja" &&
                        it.languageView?.effectiveTarget == "ja"
                }
            }
            activeController.toggleSubtitleTranslation()
            withTimeout(15_000L) {
                activeController.state.first {
                    it.showTranslatedSubtitles &&
                        it.activeTranslationTask == null &&
                        it.effectiveSecondary.any { cue -> cue.content == "First translation" }
                }
            }
            activeController.selectTargetLanguage("en")
            val failed = withTimeout(15_000L) {
                activeController.state.first {
                    it.settings.readerBilingualTargetLang == "en" &&
                        it.activeTranslationTask == null &&
                        it.translationError != null &&
                        it.effectiveSecondary.isEmpty()
                }
            }
            assertFalse(failed.showTranslatedSubtitles)
            assertTrue(failed.effectiveSecondary.isEmpty())
            assertEquals("公开字幕", failed.effectiveSubtitles.single().content)
            assertNotNull(failed.translationError)
            assertTrue(fixture.translationReads.get() >= 2)
        } finally {
            controller?.close()
            scope.cancel()
            store.close()
            host.close()
            deleteDatabaseAndKey(database)
        }
    }
}
