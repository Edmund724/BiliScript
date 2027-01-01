package com.biliscript.android

import com.biliscript.android.model.readActiveTask
import android.graphics.Bitmap
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.android.auth.BiliCredentials
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ProviderInput
import com.biliscript.android.model.ProviderTestResult
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.ReaderUiEvent
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.store.WindowCoordinator
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.mobile.theme.BiliFloatingBackButton
import com.biliscript.mobile.theme.BiliFloatingNavCircleButton
import com.biliscript.mobile.theme.BiliFloatingNavShadow
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTypography
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSectionHeader
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliSlider
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSubpageScaffold
import com.biliscript.mobile.theme.BiliSubpageScrimFadeTail
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.BiliSwitch
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.EditorialDarkColors
import com.biliscript.mobile.theme.EditorialLightColors
import com.biliscript.mobile.theme.FlymeDarkColors
import com.biliscript.mobile.theme.FlymeLightColors
import com.biliscript.mobile.theme.biliSubpageScrimColorStops
import com.biliscript.mobile.theme.calculateTopOverlayBringIntoViewDistance
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.concentricRadius
import com.biliscript.android.ui.theme.isSystemHighContrastEnabled
import com.biliscript.android.ui.theme.isSystemReducedMotionEnabled
import com.biliscript.android.ui.theme.isSystemReducedTransparencyEnabled
import com.biliscript.mobile.theme.resolveBiliScriptColors
import com.biliscript.mobile.theme.resolveDarkTheme
import com.biliscript.mobile.theme.resolveFloatingNavCircleStyle
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.KeyStore
import java.util.UUID
import com.biliscript.android.model.applyPatch
import com.biliscript.android.model.fromJson
import com.biliscript.android.model.toPatchJson
import com.biliscript.mobile.theme.ReaderIcons

@RunWith(AndroidJUnit4::class)
class DomainAndThemeTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun mobileSettingsDefaultsParsingAndDiffPatchWork() {
        val defaults = MobileSettings()
        assertFalse(defaults.onboarded)
        assertEquals(ReaderThemeMode.SYSTEM, defaults.readerTheme)
        assertEquals(ReaderPalette.FLYME, defaults.readerPalette)
        assertEquals(100, defaults.readerFontSizeScale)
        assertEquals("srt", defaults.defaultSubtitleExportFormat)
        assertEquals(150, defaults.videoCacheMaxMb)
        assertEquals(0, defaults.chatHistoryMaxCount)

        val raw = JSONObject()
            .put("onboarded", true)
            .put("readerTheme", "dark")
            .put("readerPalette", "editorial")
            .put("readerFontSizeScale", 200)
            .put("defaultSubtitleExportFormat", "vtt")
            .put("videoCacheMaxMb", 500)
            .put("chatHistoryMaxCount", 50)

        val parsed = MobileSettings.fromJson(raw)
        assertTrue(parsed.onboarded)
        assertEquals(ReaderThemeMode.DARK, parsed.readerTheme)
        assertEquals(ReaderPalette.EDITORIAL, parsed.readerPalette)
        assertEquals(130, parsed.readerFontSizeScale)
        assertEquals("vtt", parsed.defaultSubtitleExportFormat)
        assertEquals(500, parsed.videoCacheMaxMb)
        assertEquals(50, parsed.chatHistoryMaxCount)

        val fullRoundTrip = MobileSettings.fromJson(parsed.toPatchJson())
        assertEquals(parsed, fullRoundTrip)

        val updated = parsed.copy(
            readerTheme = ReaderThemeMode.LIGHT,
            autoGenerateOverview = false
        )
        val diffPatch = updated.toPatchJson(parsed)
        assertEquals(2, diffPatch.length())
        assertEquals("light", diffPatch.getString("readerTheme"))
        assertFalse(diffPatch.getBoolean("autoGenerateOverview"))
        assertFalse(diffPatch.has("videoCacheMaxMb"))

        val patched = parsed.applyPatch(diffPatch)
        assertEquals(updated, patched)
    }

    @Test
    fun providerCodecsPreserveKeySemanticsAndDetectLanErrors() {
        val keepSavedKey = ProviderInput(
            id = "openai",
            name = "OpenAI",
            baseUrl = "https://api.openai.com/v1",
            models = listOf("gpt-4.1-mini"),
            apiKey = null
        ).toJson()
        assertFalse(keepSavedKey.has("apiKey"))

        val clearSavedKey = ProviderInput(
            id = "openai",
            name = "OpenAI",
            baseUrl = "https://api.openai.com/v1",
            apiKey = ""
        ).toJson()
        assertTrue(clearSavedKey.has("apiKey"))
        assertEquals("", clearSavedKey.getString("apiKey"))

        val lanResult = ProviderTestResult.fromJson(
            JSONObject()
                .put("ok", false)
                .put("error", localNetworkNotice("AI 服务"))
        )
        assertFalse(lanResult.ok)
        assertTrue(lanResult.isLocalNetworkError)

        val normalError = ProviderTestResult.fromJson(
            JSONObject()
                .put("ok", false)
                .put("error", "连接测试失败，请检查密钥。")
        )
        assertFalse(normalError.ok)
        assertFalse(normalError.isLocalNetworkError)
    }

    @Test
    fun overviewRetryReplacesSnapshotAndPendingPreview() = runBlocking {
        val input = JSONObject().put("clipKey", "clip").put("requestId", "r1").put("kind", "overview")
        NativeHttp().use { http ->
            val generation = Generation(GenerationTask(input.toWorkerJsonObject()), http)
            val stream = GenerationStream(this)
            fun push(delta: GenerationEvent) {
                generation.accept(delta)
                val event = ReaderEvent(delta.toJsonObject().toOrgJsonObject())
                stream.appendOverview((ReaderUiEvent.fromReaderEvent(event) as ReaderUiEvent.OverviewDelta).frame)
            }
            push(generation.event("overview-delta").apply {
                putString("text", "旧摘要")
                putBoolean("hasConclusion", true)
                putJson("chapter", JSONObject().put("title", "旧章").put("from", 32).toWorkerJsonObject())
            })
            val resumed = readActiveTask(generation.preview(mutableMapOf()))
            assertEquals("旧章", resumed.partialChapters.single().title)
            assertTrue(resumed.hasConclusion)
            push(generation.event("overview-delta").apply { putString("text", "未刷新片段") })
            push(generation.event("overview-delta").apply {
                putString("text", "新")
                putBoolean("reset", true)
            })
            push(generation.event("overview-delta").apply { putString("text", "摘要") })
            stream.flush()
            assertEquals("新摘要", generation.preview(mutableMapOf()).getString("partialText"))
            assertEquals("新摘要", stream.state.value?.partialText)
            assertTrue(stream.state.value!!.partialChapters.isEmpty())
            assertFalse(stream.state.value!!.hasConclusion)
            assertTrue(readActiveTask(generation.preview(mutableMapOf())).partialChapters.isEmpty())
            stream.replace(null)
        }
    }

    @Test
    fun readerSnapshotAndEventsParseAllProtocolShapes() {
        val clipKey = "bilibili|BV1xx411c7mD|12345"
        val snapshotPayload = JSONObject()
            .put("type", "snapshot")
            .put("clipKey", clipKey)
            .put(
                "snapshot",
                JSONObject()
                    .put(
                        "clip",
                        JSONObject()
                            .put("site", "bilibili")
                            .put("bvid", "BV1xx411c7mD")
                            .put("aid", "98765")
                            .put("cid", 12345)
                            .put("pageIndex", 2)
                            .put("pageCount", 3)
                            .put("title", "测试视频")
                            .put("author", "测试UP")
                            .put("url", "https://www.bilibili.com/video/BV1xx411c7mD?p=2")
                            .put("videoDuration", 185.5)
                            .put("selectedSubtitleId", "track-1")
                            .put("selectedSubtitleLang", "zh-CN")
                            .put("subtitleFetchState", "ready")
                            .put("noSubtitleReason", JSONObject.NULL)
                            .put(
                                "subtitleOptions",
                                JSONArray().put(
                                    JSONObject()
                                        .put("id", "track-1")
                                        .put("lan", "ai-zh")
                                        .put("lanDoc", "中文（自动生成）")
                                )
                            )
                            .put(
                                "subtitleBody",
                                JSONArray().put(
                                    JSONObject().put("from", 1.0).put("to", 3.5).put("content", "第一句")
                                )
                            )
                    )
                    .put("asrEligible", false)
                    .put(
                        "pages",
                        JSONArray().put(
                            JSONObject().put("title", "P1").put("input", "https://www.bilibili.com/video/BV1xx411c7mD?p=1")
                        )
                    )
                    .put(
                        "secondary",
                        JSONObject()
                            .put("language", "en")
                            .put("body", JSONArray().put(JSONObject().put("from", 1.0).put("to", 3.5).put("content", "First line")))
                    )
                    .put("conversationId", "conv-42")
                    .put(
                        "overview",
                        JSONObject()
                            .put("summary", "核心摘要")
                            .put(
                                "chapters",
                                JSONArray().put(
                                    JSONObject().put("from", 12).put("to", 60).put("title", "开场").put("summary", "背景")
                                )
                            )
                    )
                    .put(
                        "highlights",
                        JSONArray().put(
                            JSONObject()
                                .put("id", "hl-1")
                                .put("text", "重点片段")
                                .put("from", 1.0)
                                .put("source", "subtitle")
                                .put("subtitleIndex", 0)
                                .put("createdAt", 1700000000000L)
                        )
                    )
                    .put(
                        "activeTasks",
                        JSONArray().put(
                            JSONObject()
                                .put("requestId", "req-1")
                                .put("kind", "chat")
                                .put("progress", "正在生成内容")
                                .put("partialText", "回答中")
                                .put("partialThinking", "思考中")
                                .put("conversationId", "conv-42")
                        )
                    )
            )

        val snapshotEvent = ReaderEvent(snapshotPayload)
        val parsedSnapshot = ReaderSnapshotModel.fromReaderEvent(snapshotEvent)
        assertNotNull(parsedSnapshot)
        parsedSnapshot!!
        assertEquals(clipKey, parsedSnapshot.clipKey)
        assertEquals(98765L, parsedSnapshot.clip.aid)
        assertEquals(12345L, parsedSnapshot.clip.cid)
        assertEquals(2, parsedSnapshot.clip.pageIndex)
        assertEquals(3, parsedSnapshot.clip.totalPages)
        assertEquals(185.5, parsedSnapshot.clip.durationSec, 0.001)
        assertNull(parsedSnapshot.clip.noSubtitleReason)
        assertTrue(parsedSnapshot.clip.subtitleTracks.single().isAuto)
        assertEquals("第一句", parsedSnapshot.clip.subtitleBody.single().content)
        assertEquals("First line", parsedSnapshot.secondaryBody.single().content)
        assertEquals("en", parsedSnapshot.secondaryLang)
        assertEquals("conv-42", parsedSnapshot.conversationId)
        assertEquals("核心摘要", parsedSnapshot.overview?.summary)
        assertEquals("开场", parsedSnapshot.overview?.chapters?.single()?.title)
        assertEquals(12.0, parsedSnapshot.overview?.chapters?.single()?.timeSec ?: -1.0, 0.001)
        assertEquals("hl-1", parsedSnapshot.highlights.single().id)
        assertEquals("回答中", parsedSnapshot.activeTasks.single().partialText)

        assertTrue(ReaderUiEvent.fromReaderEvent(snapshotEvent) is ReaderUiEvent.Snapshot)

        val progress = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "progress")
                    .put("clipKey", clipKey)
                    .put("requestId", "r1")
                    .put("message", "转写中")
                    .put("fraction", 0.5)
            )
        ) as ReaderUiEvent.Progress
        assertEquals("转写中", progress.message)
        assertEquals(0.5, progress.fraction ?: -1.0, 0.001)

        val asrReady = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "asr-ready")
                    .put("clipKey", clipKey)
                    .put("requestId", "r1")
                    .put(
                        "subtitles",
                        JSONObject()
                            .put("trackId", "asr")
                            .put("language", "zh")
                            .put("body", JSONArray().put(JSONObject().put("from", 0).put("to", 2).put("content", "你好")))
                    )
            )
        ) as ReaderUiEvent.SubtitlesReady
        assertEquals("asr", asrReady.trackId)
        assertEquals("你好", asrReady.body.single().content)

        val translationDelta = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "translation-delta")
                    .put("clipKey", clipKey)
                    .put("requestId", "r2")
                    .put("startIndex", 4)
                    .put("items", JSONArray().put(JSONObject().put("from", 4).put("to", 6).put("content", "Hello")))
            )
        ) as ReaderUiEvent.TranslationDelta
        assertEquals(4, translationDelta.startIndex)
        assertEquals("Hello", translationDelta.items.single().content)

        val translationReady = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "translation-ready")
                    .put("clipKey", clipKey)
                    .put("requestId", "r2")
                    .put("subtitles", JSONObject().put("language", "en").put("body", JSONArray()))
            )
        ) as ReaderUiEvent.TranslationReady
        assertEquals("en", translationReady.language)

        val overviewDelta = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "overview-delta")
                    .put("clipKey", clipKey)
                    .put("requestId", "r3")
                    .put("text", "部分摘要")
            )
        ) as ReaderUiEvent.OverviewDelta
        assertEquals("部分摘要", overviewDelta.frame.text)

        val overviewReady = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "overview-ready")
                    .put("clipKey", clipKey)
                    .put("requestId", "r3")
                    .put("analysis", JSONObject().put("summary", "完整摘要"))
            )
        ) as ReaderUiEvent.OverviewReady
        assertEquals("完整摘要", overviewReady.analysis.summary)

        val chatTool = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "chat")
                    .put("clipKey", clipKey)
                    .put("requestId", "r4")
                    .put("conversationId", "conv-42")
                    .put(
                        "event",
                        JSONObject()
                            .put("type", "tool-call")
                            .put("name", "web_search")
                            .put("args", JSONObject().put("query", "BiliScript"))
                    )
            )
        ) as ReaderUiEvent.ChatStream
        assertEquals("tool-call", chatTool.frame.eventType)
        assertEquals("web_search", chatTool.frame.toolName)
        assertEquals("BiliScript", chatTool.frame.toolQuery)

        assertTrue(
            ReaderUiEvent.fromReaderEvent(
                ReaderEvent(JSONObject().put("type", "cancelled").put("clipKey", clipKey).put("requestId", "r4"))
            ) is ReaderUiEvent.Cancelled
        )

        val failedCost = ReaderUiEvent.fromReaderEvent(
            ReaderEvent(
                JSONObject()
                    .put("type", "failed")
                    .put("clipKey", clipKey)
                    .put("requestId", "r5")
                    .put("error", "费用确认：本次预计消耗较高。")
            )
        ) as ReaderUiEvent.Failed
        assertTrue(failedCost.isCostGuardError)
        assertFalse(failedCost.isLocalNetworkError)
    }

    @Test
    fun readerStoreSeedsFromBootstrapPrefsAndPersistsSettings() = runBlocking {
        val database = "store-${UUID.randomUUID()}.db"
        val prefs = UiBootstrapPrefs(context)
        val originalBootstrap = prefs.read()
        val storage = NativeStorage(context, database)
        val host = ReaderHost(context, storage)
        var store: ReaderStore? = null
        try {
            prefs.syncFromSettings(
                JSONObject()
                    .put("readerTheme", "dark")
                    .put("readerPalette", "editorial")
                    .put("onboarded", true)
            )
            store = ReaderStore(context, host, prefs)
            // Synchronous frame-0 seed without waiting for QuickJS
            assertEquals(ReaderThemeMode.DARK, store.settings.value.readerTheme)
            assertEquals(ReaderPalette.EDITORIAL, store.settings.value.readerPalette)
            assertTrue(store.settings.value.onboarded)
            assertFalse(store.settingsLoaded.value)

            val updated = store.updateSettings(
                JSONObject()
                    .put("readerTheme", "light")
                    .put("readerPalette", "editorial")
                    .put("readerFontSizeScale", 115)
            ).getOrThrow()
            assertTrue(store.settingsLoaded.value)
            assertEquals(ReaderThemeMode.LIGHT, updated.readerTheme)
            assertEquals(ReaderPalette.EDITORIAL, updated.readerPalette)
            assertEquals(115, updated.readerFontSizeScale)
            assertEquals("light", prefs.read().readerTheme)
            assertEquals("editorial", prefs.read().readerPalette)

            val onboarded = store.completeOnboarding().getOrThrow()
            assertTrue(onboarded.onboarded)
            assertTrue(prefs.read().onboarded)

            val exported = store.exportRedactedSettingsJson().getOrThrow()
            assertEquals("biliscript", JSONObject(exported).getString("app"))

            val clearedBytes = store.clearDerivedCache().getOrThrow()
            assertEquals(0L, clearedBytes)
            assertEquals(0L, store.cacheBytes.value)

            BiliCredentialStore(storage).save(
                BiliCredentials(
                    sessdata = "test%2Csess",
                    biliJct = "test_jct",
                    dedeUserId = "42",
                    uname = "Tester"
                )
            )
            store.authManager.initialize()
            assertEquals(AuthAccountState.Authenticated(mid = 42L, uname = "Tester"), store.accountState.value)
            store.authManager.logout(launchClearAuthProcess = {})
            assertEquals(AuthAccountState.Anonymous, store.accountState.value)
        } finally {
            store?.close()
            host.close()
            prefs.syncFromSettings(
                JSONObject()
                    .put("readerTheme", originalBootstrap.readerTheme)
                    .put("readerPalette", originalBootstrap.readerPalette)
                    .put("onboarded", originalBootstrap.onboarded)
            )
            context.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    @Test
    fun fourQuadrantTokensAreOrthogonalAndRespectDesignRedlines() {
        val quadrants = listOf(
            resolveBiliScriptColors(darkTheme = false, palette = ReaderPalette.FLYME),
            resolveBiliScriptColors(darkTheme = true, palette = ReaderPalette.FLYME),
            resolveBiliScriptColors(darkTheme = false, palette = ReaderPalette.EDITORIAL),
            resolveBiliScriptColors(darkTheme = true, palette = ReaderPalette.EDITORIAL)
        )
        assertEquals(FlymeLightColors, quadrants[0])
        assertEquals(FlymeDarkColors, quadrants[1])
        assertEquals(EditorialLightColors, quadrants[2])
        assertEquals(EditorialDarkColors, quadrants[3])

        // All 4 quadrants must have distinct canvases and accents
        assertEquals(4, quadrants.map { it.canvas }.toSet().size)
        assertEquals(4, quadrants.map { it.accent }.toSet().size)

        // Exact palette/dark flags
        assertFalse(FlymeLightColors.isEditorial)
        assertFalse(FlymeLightColors.isDark)
        assertFalse(FlymeDarkColors.isEditorial)
        assertTrue(FlymeDarkColors.isDark)
        assertTrue(EditorialLightColors.isEditorial)
        assertFalse(EditorialLightColors.isDark)
        assertTrue(EditorialDarkColors.isEditorial)
        assertTrue(EditorialDarkColors.isDark)

        // Dark quadrant filled CTA ink MUST be dark ink, NEVER pure white
        assertNotEquals(Color.White, FlymeDarkColors.onAccent)
        assertNotEquals(Color.White, EditorialDarkColors.onAccent)
        assertEquals(Color(0xFF0F1215), FlymeDarkColors.onAccent)
        assertEquals(Color(0xFF262624), EditorialDarkColors.onAccent)
        // Editorial Light elevated white card on warm ivory canvas; Editorial Dark dedicated AA danger
        assertEquals(Color(0xFFFAF9F5), EditorialLightColors.canvas)
        assertEquals(Color(0xFFFFFFFF), EditorialLightColors.card)
        assertEquals(Color(0xFFB85332), EditorialLightColors.accent)
        assertEquals(Color(0xFF262624), EditorialDarkColors.canvas)
        assertEquals(Color(0xFFE4886A), EditorialDarkColors.accent)
        assertEquals(Color(0xFFF66C6D), EditorialDarkColors.danger)
        // Flyme Light warn token matches amber-600 for WCAG AA contrast on white surfaces
        assertEquals(Color(0xFF945D10), FlymeLightColors.warn)
        // Preserve soft 24dp card radius in Flyme and concentric radius helper
        assertEquals(24.dp, FlymeLightColors.cardRadius)
        assertEquals(24.dp, FlymeDarkColors.cardRadius)
        assertEquals(18.dp, EditorialLightColors.cardRadius)
        assertEquals(16.dp, concentricRadius(24.dp, 8.dp))
        assertEquals(0.dp, concentricRadius(8.dp, 12.dp))

        // WCAG AA (>= 4.5:1) contrast for tintedAccentText over accentSoft on both card and canvas across all 4 quadrants
        fun wcagContrast(fg: Color, bg: Color): Double {
            val l1 = fg.luminance().toDouble()
            val l2 = bg.luminance().toDouble()
            val lighter = maxOf(l1, l2)
            val darker = minOf(l1, l2)
            return (lighter + 0.05) / (darker + 0.05)
        }
        for (q in quadrants) {
            val onCardBg = q.accentSoft.compositeOver(q.card)
            val onCanvasBg = q.accentSoft.compositeOver(q.canvas)
            val cardRatio = wcagContrast(q.tintedAccentText, onCardBg)
            val canvasRatio = wcagContrast(q.tintedAccentText, onCanvasBg)
            assertTrue("Expected tintedAccentText AA >= 4.5 on card, got $cardRatio", cardRatio >= 4.5)
            assertTrue("Expected tintedAccentText AA >= 4.5 on canvas, got $canvasRatio", canvasRatio >= 4.5)
        }

        // Theme mode resolution orthogonality
        assertFalse(resolveDarkTheme(ReaderThemeMode.LIGHT, systemDark = true))
        assertTrue(resolveDarkTheme(ReaderThemeMode.DARK, systemDark = false))
        assertTrue(resolveDarkTheme(ReaderThemeMode.SYSTEM, systemDark = true))
        assertFalse(resolveDarkTheme(ReaderThemeMode.SYSTEM, systemDark = false))

        // Typography redlines: Editorial uses Serif on headings & quotes, Flyme uses SansSerif
        val editorialType = BiliScriptTypography(ReaderPalette.EDITORIAL, 100)
        val flymeType = BiliScriptTypography(ReaderPalette.FLYME, 100)
        assertEquals(FontFamily.Serif, editorialType.material.headlineLarge.fontFamily)
        assertEquals(FontFamily.Serif, editorialType.material.titleLarge.fontFamily)
        assertEquals(FontFamily.Serif, editorialType.quote.fontFamily)
        assertEquals(FontFamily.SansSerif, flymeType.material.headlineLarge.fontFamily)
        assertEquals(FontFamily.SansSerif, flymeType.quote.fontFamily)
        assertEquals("tnum", tabularNumberStyle(TextStyle.Default).fontFeatureSettings)
    }

    @Test
    fun actionAndIconButtonsClearPressFeedbackPromptly() {
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Row {
                    BiliSecondaryButton(text = "放大", onClick = {})
                    BiliTouchIconButton(onClick = {}, contentDescription = "展开全屏") { Text("↗") }
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.mainClock.autoAdvance = false
        assertButtonFeedback(composeRule.onNodeWithText("放大"))
        assertButtonFeedback(composeRule.onNodeWithContentDescription("展开全屏"))
    }

    private fun assertButtonFeedback(button: SemanticsNodeInteraction) {
        fun background() = button.captureToImage().asAndroidBitmap().run { getPixel(width / 6, height / 2) }
        val idle = background()
        button.performTouchInput { down(center) }
        composeRule.mainClock.advanceTimeBy(160)
        composeRule.waitUntil(timeoutMillis = 1000) { background() != idle }
        button.performTouchInput { up() }
        composeRule.mainClock.advanceTimeBy(112)
        assertEquals(idle, background())

        button.performTouchInput { click() }
        composeRule.mainClock.advanceTimeByFrame()
        assertNotEquals(idle, background())
        button.performTouchInput { down(center) }
        composeRule.mainClock.advanceTimeBy(160)
        button.performTouchInput { cancel() }
        composeRule.mainClock.advanceTimeByFrame()
        assertEquals(idle, background())
    }

    @Test
    fun composeThemeAndComponentsEnforceEditorialTypographyAndTouchTargets() {
        var capturedHeadlineFamily: FontFamily? = null
        var capturedOnAccent: Color? = null
        var capturedIsEditorial = false
        var selectedOption = ReaderPalette.FLYME
        var primaryClicks = 0

        composeRule.setContent {
            BiliScriptTheme(
                mode = ReaderThemeMode.DARK,
                palette = ReaderPalette.EDITORIAL,
                fontSizeScale = 110
            ) {
                capturedHeadlineFamily = MaterialTheme.typography.headlineMedium.fontFamily
                capturedOnAccent = BiliScriptTheme.colors.onAccent
                capturedIsEditorial = BiliScriptTheme.colors.isEditorial
                BiliSurfaceCard {
                    Column {
                        BiliSectionHeader(title = "概览")
                        BiliStatusDot(label = "已就绪", tone = BiliStatusTone.SUCCESS)
                        BiliPrimaryButton(
                            text = "开始",
                            onClick = { primaryClicks++ },
                            modifier = Modifier.testTag("primary-btn")
                        )
                        BiliPrimaryButton(
                            text = "处理中按钮",
                            onClick = { primaryClicks++ },
                            busy = true,
                            modifier = Modifier.testTag("busy-btn")
                        )
                        BiliTouchIconButton(
                            onClick = {},
                            contentDescription = "刷新",
                            modifier = Modifier.testTag("icon-btn")
                        ) {
                            Text("R")
                        }
                        BiliSegmentedControl(
                            options = listOf(
                                BiliSegmentOption(ReaderPalette.FLYME, "默认"),
                                BiliSegmentOption(ReaderPalette.EDITORIAL, "刊物")
                            ),
                            selected = selectedOption,
                            onSelect = { selectedOption = it }
                        )
                    }
                }
            }
        }

        composeRule.waitForIdle()
        assertEquals(FontFamily.Serif, capturedHeadlineFamily)
        assertEquals(Color(0xFF262624), capturedOnAccent)
        assertTrue(capturedIsEditorial)

        composeRule.onNodeWithText("概览").assertIsDisplayed()
        composeRule.onNodeWithText("已就绪").assertIsDisplayed()
        composeRule.onNodeWithTag("primary-btn")
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(1, primaryClicks)

        composeRule.onNodeWithTag("busy-btn")
            .assertHeightIsAtLeast(44.dp)
            .assertIsNotEnabled()

        composeRule.onNodeWithContentDescription("刷新")
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)

        composeRule.onNodeWithText("刊物").performClick()
        composeRule.waitForIdle()
        assertEquals(ReaderPalette.EDITORIAL, selectedOption)
    }

    @Test
    @SdkSuppress(minSdkVersion = 33)
    fun lightGlassPreservesSelectedText() = assertGlassSelection(ReaderThemeMode.LIGHT, FlymeLightColors.tintedAccentText)

    @Test
    @SdkSuppress(minSdkVersion = 33)
    fun darkGlassPreservesSelectedText() = assertGlassSelection(ReaderThemeMode.DARK, FlymeDarkColors.tintedAccentText)

    private fun assertGlassSelection(mode: ReaderThemeMode, selectedColor: Color) {
        assumeFalse(
            isSystemReducedMotionEnabled(context) ||
                isSystemReducedTransparencyEnabled(context) ||
                isSystemHighContrastEnabled(context)
        )
        val inset = 16.dp
        composeRule.setContent {
            BiliScriptTheme(mode = mode, palette = ReaderPalette.FLYME) {
                Box(Modifier.testTag("glass").background(BiliScriptTheme.colors.card).padding(inset)) {
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption(0, "字幕"),
                            BiliSegmentOption(1, "概览"),
                            BiliSegmentOption(2, "对话")
                        ),
                        selected = 1,
                        onSelect = {}
                    )
                }
            }
        }
        composeRule.waitForIdle()
        composeRule.mainClock.autoAdvance = false
        val glass = composeRule.onNodeWithTag("glass")
        val idle = glass.captureGlass(mode, "idle")
        glass.performTouchInput { down(center) }
        composeRule.mainClock.advanceTimeBy(400)
        val pressed = glass.captureGlass(mode, "pressed")
        glass.performTouchInput {
            moveBy(Offset(width * 0.08f, 0f))
            moveBy(Offset(width * 0.04f, 0f))
            moveBy(Offset(width * 0.04f, 0f))
            moveBy(Offset(width * 0.03f, 0f))
        }
        composeRule.mainClock.advanceTimeByFrame()
        val dragging = glass.captureGlass(mode, "dragging")
        glass.performTouchInput { cancel() }

        val x = pressed.width / 2
        val y = with(composeRule.density) { (inset + 2.dp).roundToPx() }
        assertNotEquals("按压时玻璃应扩展到静态指示器外侧", idle.getPixel(x, y), pressed.getPixel(x, y))
        assertTrue("按压时应保留选中文字颜色", pressed.hasSegmentColor(1, selectedColor))
        assertTrue("拖动时预选项应显示选中文字颜色", dragging.hasSegmentColor(2, selectedColor))
        assertFalse("拖动时原选项应恢复普通文字颜色", dragging.hasSegmentColor(1, selectedColor))
    }

    private fun SemanticsNodeInteraction.captureGlass(mode: ReaderThemeMode, state: String): Bitmap {
        val image = captureToImage().asAndroidBitmap()
        if (InstrumentationRegistry.getArguments().getString("layoutScreenshots") == "true") {
            File(context.cacheDir, "glass-$mode-$state.png").outputStream().use {
                image.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        return image
    }

    private fun Bitmap.hasSegmentColor(index: Int, color: Color): Boolean {
        val slotWidth = width / 3
        val pixels = IntArray(slotWidth * height)
        getPixels(pixels, 0, slotWidth, index * slotWidth, 0, slotWidth, height)
        return color.toArgb() in pixels
    }

    @Test
    fun flymeLightLiquidGlassSegmentedControlUsesFrostedWhiteTrackAndSupportsDragAndTap() {
        assertEquals(Color(0xFFFFFFFF).copy(alpha = 0.54f), FlymeLightColors.pillTrackBg)
        assertTrue(FlymeLightColors.pillTrackHasShadow)
        assertFalse(FlymeDarkColors.pillTrackHasShadow)
        assertFalse(EditorialLightColors.pillTrackHasShadow)
        assertFalse(EditorialDarkColors.pillTrackHasShadow)
        assertEquals(Color(0xFFFFFFFF), EditorialLightColors.pillTrackBg)
        assertEquals(Color(0xFF0F172A).copy(alpha = 0.06f), FlymeLightColors.pillIndicatorTop)
        assertEquals(Color.Transparent, FlymeLightColors.pillIndicatorBorder)
        assertEquals(Color(0xFFFFFFFF).copy(alpha = 0.12f), FlymeDarkColors.pillIndicatorTop)
        assertEquals(Color.Transparent, FlymeDarkColors.pillIndicatorBorder)

        var selectedTab by mutableStateOf("subtitles")
        var sliderVal by mutableStateOf(100f)
        var switchVal by mutableStateOf(false)

        composeRule.setContent {
            BiliScriptTheme(
                mode = ReaderThemeMode.LIGHT,
                palette = ReaderPalette.FLYME
            ) {
                Column {
                    BiliSegmentedControl(
                        options = listOf(
                            BiliSegmentOption("subtitles", "字幕"),
                            BiliSegmentOption("overview", "概览"),
                            BiliSegmentOption("chat", "对话")
                        ),
                        selected = selectedTab,
                        onSelect = { selectedTab = it },
                        modifier = Modifier.testTag("liquid_glass_segmented")
                    )
                    BiliSlider(
                        value = sliderVal,
                        onValueChange = { sliderVal = it },
                        valueRange = 70f..130f,
                        steps = 11,
                        modifier = Modifier.testTag("bili_slider_test")
                    )
                    BiliSwitch(
                        checked = switchVal,
                        onCheckedChange = { switchVal = it },
                        modifier = Modifier.testTag("bili_switch_test")
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("liquid_glass_segmented")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)

        composeRule.onNodeWithText("概览").assertPressTintAndCancel(x = 0.16f, y = 0.5f)
        assertEquals("subtitles", selectedTab)
        composeRule.onNodeWithTag("liquid_glass_segmented").performTouchInput {
            swipeRight(startX = width * 0.16f, endX = width * 0.84f, durationMillis = 180L)
        }
        composeRule.waitForIdle()
        assertEquals("chat", selectedTab)

        composeRule.onNodeWithText("概览").performClick()
        composeRule.waitForIdle()
        assertEquals("overview", selectedTab)

        composeRule.onNodeWithTag("bili_slider_test")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(115f)) }
        composeRule.waitForIdle()
        assertEquals(115f, sliderVal, 0.01f)

        composeRule.onNodeWithTag("bili_switch_test")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(44.dp)
            .assertTouchHeightIsEqualTo(48.dp)
            .performClick()
        composeRule.waitForIdle()
        assertTrue(switchVal)
    }

    @Test
    fun floatingNavCircleStyleScrimStopsAndBringIntoViewSpecEnforceContracts() {
        val flymeLight = resolveFloatingNavCircleStyle(FlymeLightColors, enabled = true, busy = false)
        assertEquals(FlymeLightColors.card, flymeLight.containerColor)
        assertEquals(BorderStroke(0.5.dp, FlymeLightColors.border), flymeLight.border)
        assertEquals(FlymeLightColors.textPrimary, flymeLight.iconTint)
        assertEquals(BiliFloatingNavShadow.ELEVATED, flymeLight.shadow)

        val flymeDark = resolveFloatingNavCircleStyle(FlymeDarkColors, enabled = true, busy = false)
        assertEquals(FlymeDarkColors.card, flymeDark.containerColor)
        assertEquals(BorderStroke(0.5.dp, FlymeDarkColors.border), flymeDark.border)
        assertEquals(BiliFloatingNavShadow.ELEVATED, flymeDark.shadow)

        val editorialLight = resolveFloatingNavCircleStyle(EditorialLightColors, enabled = true, busy = false)
        assertEquals(EditorialLightColors.card, editorialLight.containerColor)
        assertEquals(BorderStroke(1.dp, EditorialLightColors.border), editorialLight.border)
        assertEquals(BiliFloatingNavShadow.SUBTLE, editorialLight.shadow)

        val editorialDark = resolveFloatingNavCircleStyle(EditorialDarkColors, enabled = true, busy = false)
        assertEquals(EditorialDarkColors.card, editorialDark.containerColor)
        assertEquals(BorderStroke(1.dp, EditorialDarkColors.border), editorialDark.border)
        assertEquals(BiliFloatingNavShadow.NONE, editorialDark.shadow)

        val quadrants = listOf(FlymeLightColors, FlymeDarkColors, EditorialLightColors, EditorialDarkColors)
        for (q in quadrants) {
            val disabled = resolveFloatingNavCircleStyle(q, enabled = false, busy = false)
            assertEquals(q.surface3, disabled.containerColor)
            assertNull(disabled.border)
            assertEquals(q.textFaint, disabled.iconTint)
            assertEquals(BiliFloatingNavShadow.NONE, disabled.shadow)

            val busy = resolveFloatingNavCircleStyle(q, enabled = true, busy = true)
            assertEquals(q.card, busy.containerColor)
            assertEquals(BorderStroke(if (q.isEditorial) 1.dp else 0.5.dp, q.border), busy.border)
            assertEquals(BiliFloatingNavShadow.NONE, busy.shadow)

            val highContrast = resolveFloatingNavCircleStyle(
                q,
                enabled = true,
                busy = false,
                highContrast = true
            )
            assertEquals(BorderStroke(1.dp, q.border), highContrast.border)
            assertEquals(BiliFloatingNavShadow.NONE, highContrast.shadow)

            val reducedTransparency = resolveFloatingNavCircleStyle(
                q,
                enabled = true,
                busy = false,
                reducedTransparency = true
            )
            assertEquals(BorderStroke(1.dp, q.border), reducedTransparency.border)
            assertEquals(BiliFloatingNavShadow.NONE, reducedTransparency.shadow)
        }

        val stops = biliSubpageScrimColorStops(EditorialLightColors.canvas)
        assertEquals(6, stops.size)
        assertEquals(0.0f, stops[0].first, 0.0001f)
        assertEquals(1.0f, stops[0].second.alpha, 0.005f)
        assertEquals(0.34f, stops[1].first, 0.0001f)
        assertEquals(1.0f, stops[1].second.alpha, 0.005f)
        assertEquals(0.52f, stops[2].first, 0.0001f)
        assertEquals(0.94f, stops[2].second.alpha, 0.005f)
        assertEquals(0.70f, stops[3].first, 0.0001f)
        assertEquals(0.72f, stops[3].second.alpha, 0.005f)
        assertEquals(0.86f, stops[4].first, 0.0001f)
        assertEquals(0.34f, stops[4].second.alpha, 0.005f)
        assertEquals(1.0f, stops[5].first, 0.0001f)
        assertEquals(0.0f, stops[5].second.alpha, 0.005f)
        assertEquals(EditorialLightColors.canvas.red, stops[5].second.red, 0.005f)
        assertEquals(20.dp, BiliSubpageScrimFadeTail)

        val defaultDelegate: (Float, Float, Float) -> Float = { offset, size, containerSize ->
            val trailingEdge = offset + size
            when {
                offset >= 0f && trailingEdge <= containerSize -> 0f
                offset < 0f && trailingEdge > containerSize -> 0f
                kotlin.math.abs(offset) < kotlin.math.abs(trailingEdge - containerSize) -> offset
                else -> trailingEdge - containerSize
            }
        }
        assertEquals(
            -80f,
            calculateTopOverlayBringIntoViewDistance(
                offset = 40f,
                size = 60f,
                containerSize = 800f,
                topInsetPx = 120f,
                delegate = defaultDelegate
            ),
            0.01f
        )
        assertEquals(
            0f,
            calculateTopOverlayBringIntoViewDistance(
                offset = 200f,
                size = 60f,
                containerSize = 800f,
                topInsetPx = 120f,
                delegate = defaultDelegate
            ),
            0.01f
        )
        assertEquals(
            40f,
            calculateTopOverlayBringIntoViewDistance(
                offset = 760f,
                size = 80f,
                containerSize = 800f,
                topInsetPx = 120f,
                delegate = defaultDelegate
            ),
            0.01f
        )
        assertEquals(
            0f,
            calculateTopOverlayBringIntoViewDistance(
                offset = 10f,
                size = 40f,
                containerSize = 100f,
                topInsetPx = 120f,
                delegate = defaultDelegate
            ),
            0.01f
        )
    }

    @OptIn(ExperimentalFoundationApi::class)
    @Test
    fun subpageScaffoldAndFloatingNavButtonsEnforceTouchTargetsScrollAndFocusProtection() {
        var backClicks = 0
        var disabledClicks = 0
        var busyClicks = 0
        var capturedPadding: Dp = 0.dp
        var capturedScrolled = false
        var capturedBringIntoViewSpec: BringIntoViewSpec? = null

        composeRule.setContent {
            BiliScriptTheme(
                mode = ReaderThemeMode.DARK,
                palette = ReaderPalette.EDITORIAL
            ) {
                val listState = rememberLazyListState()
                val isScrolled by remember {
                    derivedStateOf {
                        listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0
                    }
                }
                capturedScrolled = isScrolled

                BiliSubpageScaffold(
                    title = "外观设置",
                    isScrolled = isScrolled,
                    onBack = { backClicks++ },
                    backButtonTestTag = "subpage_back_btn",
                    applyStatusBarPadding = false,
                    trailing = {
                        Row {
                            BiliFloatingNavCircleButton(
                                onClick = { disabledClicks++ },
                                contentDescription = "不可用操作",
                                enabled = false,
                                icon = ReaderIcons.refresh,
                                modifier = Modifier.testTag("subpage_disabled_btn")
                            )
                            BiliFloatingNavCircleButton(
                                onClick = { busyClicks++ },
                                contentDescription = "刷新列表",
                                busy = true,
                                icon = ReaderIcons.refresh,
                                modifier = Modifier.testTag("subpage_busy_btn")
                            )
                        }
                    },
                    bottomBar = {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("subpage_bottom_bar")
                        ) {
                            Text("底部操作栏")
                        }
                    }
                ) { topOverlayPadding ->
                    capturedPadding = topOverlayPadding
                    capturedBringIntoViewSpec = LocalBringIntoViewSpec.current
                    LazyColumn(
                        state = listState,
                        contentPadding = PaddingValues(top = topOverlayPadding),
                        modifier = Modifier
                            .fillMaxSize()
                            .testTag("subpage_list")
                    ) {
                        items(24) { index ->
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(72.dp)
                                    .testTag("subpage_item_$index")
                            ) {
                                Text("条目 $index")
                            }
                        }
                    }
                }
            }
        }

        composeRule.waitForIdle()
        assertTrue("Expected topOverlayPadding >= 52.dp, got $capturedPadding", capturedPadding >= 52.dp)
        assertFalse(capturedScrolled)

        val firstItemTop = composeRule.onNodeWithTag("subpage_item_0").getUnclippedBoundsInRoot().top
        assertTrue("Expected first item top >= 52.dp to avoid header overlap, got $firstItemTop", firstItemTop >= 52.dp)

        composeRule.onNodeWithText("外观设置").assertIsDisplayed()
        composeRule.onNodeWithTag("subpage_bottom_bar").assertIsDisplayed()

        composeRule.onNodeWithTag("subpage_back_btn")
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(1, backClicks)

        composeRule.onNodeWithTag("subpage_disabled_btn")
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .assertIsNotEnabled()
            .performClick()
        composeRule.waitForIdle()
        assertEquals(0, disabledClicks)

        composeRule.onNodeWithTag("subpage_busy_btn")
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .assertIsNotEnabled()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "处理中"))
            .performClick()
        composeRule.waitForIdle()
        assertEquals(0, busyClicks)

        val spec = capturedBringIntoViewSpec
        assertNotNull(spec)
        val scrollDelta = spec!!.calculateScrollDistance(
            offset = 10f,
            size = 48f,
            containerSize = 1200f
        )
        assertTrue("Expected negative BringIntoView scroll delta to clear top overlay, got $scrollDelta", scrollDelta < 0f)

        composeRule.onNodeWithTag("subpage_list").performTouchInput {
            swipeUp(startY = height * 0.7f, endY = height * 0.15f, durationMillis = 160L)
        }
        composeRule.waitForIdle()
        assertTrue("Expected list scroll under overlay to set isScrolled", capturedScrolled)
    }

    @Test
    fun subpageScaffoldCustomLeadingOverridesDefaultBackButton() {
        var defaultBackClicks = 0
        var customLeadingClicks = 0

        composeRule.setContent {
            BiliScriptTheme(
                mode = ReaderThemeMode.LIGHT,
                palette = ReaderPalette.FLYME
            ) {
                BiliSubpageScaffold(
                    title = "自定义返回",
                    isScrolled = false,
                    onBack = { defaultBackClicks++ },
                    backButtonTestTag = "unused_default_back",
                    applyStatusBarPadding = false,
                    leading = {
                        BiliFloatingBackButton(
                            onClick = { customLeadingClicks++ },
                            contentDescription = "返回阅读",
                            modifier = Modifier.testTag("custom_leading_back")
                        )
                    }
                ) { _ ->
                    Box(modifier = Modifier.fillMaxSize())
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("custom_leading_back")
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        assertEquals(1, customLeadingClicks)
        assertEquals(0, defaultBackClicks)
        composeRule.onNodeWithTag("unused_default_back").assertDoesNotExist()
    }

    @Test
    fun windowCoordinatorHandlesEmptyStateSafely() {
        val coordinator = WindowCoordinator()
        assertFalse(coordinator.hasActiveShareWindow())
        assertFalse(coordinator.closeActiveShareWindow())
    }
}
