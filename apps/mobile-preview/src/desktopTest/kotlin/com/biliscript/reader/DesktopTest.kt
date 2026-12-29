package com.biliscript.reader

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import com.biliscript.mobile.markdown.MarkdownView
import com.biliscript.mobile.reader.PartSearchTarget
import com.biliscript.mobile.reader.VideoPageItem
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.widgets.LocalWidgetHost
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import java.util.concurrent.Executors
import javax.imageio.ImageIO
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class DesktopTest {
    private fun ComposeUiTest.waitFor(tag: String) {
        waitUntil(timeoutMillis = 15000) { onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun ComposeUiTest.captureReader(name: String) {
        val file = File("build/reports/reader-screenshots/$name.png")
        file.parentFile.mkdirs()
        val bitmap = onNodeWithTag("workspace").captureToImage().toAwtImage()
        assertTrue(ImageIO.write(bitmap, "png", file))
    }

    @Test fun phoneSearchOpensTheSecondPartAtTheOriginalCue() {
        val replay = Replay(::asset, fixture = { url, _ -> twoPartViewFixture(url) }) {}
        DesktopSession(replay).use { host ->
            val video = runBlocking { host.reader.open() }
            val hits = mutableListOf<PartSearchTarget>()
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent {
                    ReaderApp(host.reader, prepared = video, copy = {}, onOpenPartHit = { hits.add(it) })
                }
                onNodeWithTag("reader_subtitle_search").performTextInput("中文第2段")
                onNodeWithTag("part_search_video").performClick()
                waitFor("part_search_hit_2_2_0")
                onNodeWithTag("part_search_hit_1_1_0").assertIsDisplayed()
                val second = onNodeWithTag("part_search_hit_2_2_0")
                second.assertTextContains("中文第3段")
                captureReader("part-search")
                second.performClick()
                waitUntil(timeoutMillis = 15_000) { hits.isNotEmpty() }
                runOnIdle {
                    assertEquals(2, hits.single().pageIndex)
                    assertEquals(2.506, hits.single().seconds, 0.0)
                }
            }
        }
    }

    @Test fun bilingualReaderAdaptsToThemeScaleAndWindowWithoutLosingItsPlace() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 920, height = 900) {
                var size by mutableStateOf(DpSize(390.dp, 844.dp))
                var mode by mutableStateOf(ReaderThemeMode.LIGHT)
                var palette by mutableStateOf(ReaderPalette.FLYME)
                var scale by mutableStateOf(100)
                setContent {
                    Box(Modifier.requiredSize(size)) {
                        DesktopContent(host.reader, mode, palette, scale)
                    }
                }
                waitFor("workspace")
                onNodeWithTag("reader-tab").assertIsSelected()
                captureReader("flyme-light")
                runOnIdle { mode = ReaderThemeMode.DARK }
                captureReader("flyme-dark")
                runOnIdle { palette = ReaderPalette.EDITORIAL }
                captureReader("editorial-dark")
                runOnIdle { mode = ReaderThemeMode.LIGHT }
                captureReader("editorial-light")
                runOnIdle {
                    size = DpSize(320.dp, 640.dp)
                    scale = 130
                }
                onNodeWithTag("reader_subtitle_search").assertIsDisplayed()
                onNodeWithTag("en").assertIsDisplayed()
                captureReader("narrow-large")
                runOnIdle { size = DpSize(599.dp, 419.dp) }
                onNodeWithTag("reader_compact_content").assertIsDisplayed()
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("subtitle_search_next").performClick()
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
                onNodeWithTag("subtitle_cue_body_3").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("继续阅读")
                runOnIdle {
                    size = DpSize(600.dp, 844.dp)
                    scale = 100
                }
                onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
                onNodeWithTag("subtitle_cue_body_3").assertIsSelected()
                onNodeWithTag("question").assertTextContains("继续阅读")
                captureReader("split-search")
                runOnIdle { size = DpSize(601.dp, 844.dp) }
                onNodeWithTag("reader_wide_layout").assertIsDisplayed()
                runOnIdle {
                    size = DpSize(840.dp, 720.dp)
                    scale = 70
                }
                onNodeWithTag("en").performClick()
                onNodeWithTag("subtitle_cue_timestamp_1").assertTextEquals("0:09")
                onNodeWithTag("subtitle_cue_body_1").assertTextContains("EN-5", substring = true)
                onNodeWithTag("reader_subtitle_search").assertTextContains("AI")
                onNodeWithTag("subtitle_search_match_count").assertTextContains("1/", substring = true)
                onNodeWithTag("reader_subtitle_search").performTextClearance()
                captureReader("tablet-english")
                val left = onNodeWithTag("reader_wide_left_pane")
                val before = left.getUnclippedBoundsInRoot().width
                onNodeWithTag("reader_pane_divider").performTouchInput {
                    swipe(center, center + Offset(110f, 0f))
                }
                assertTrue(left.getUnclippedBoundsInRoot().width > before)
                onNodeWithTag("zh").performClick()
                onNodeWithTag("question").assertTextContains("继续阅读")
                runOnIdle { size = DpSize(390.dp, 844.dp) }
                onNodeWithTag("chat-tab").assertIsSelected()
                onNodeWithTag("question").assertTextContains("继续阅读")
                onNodeWithTag("reader_pane_divider").assertDoesNotExist()
            }
        }
    }

    @Test fun videoLinkAndSubtitleTrackMenuSurviveChangingPanes() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 860, height = 760) {
                var size by mutableStateOf(DpSize(320.dp, 670.dp))
                val link = "https://www.bilibili.com/video/av42?p=2"
                val launches = mutableListOf<String>()
                setContent {
                    Box(Modifier.requiredSize(size)) {
                        ReaderApp(
                            reader = host.reader, copy = {}, fontSizeScale = 130, onBack = {},
                            onOpenVideo = { seconds -> launches.add(link.playbackUrl(seconds)) }
                        )
                    }
                }
                waitFor("workspace")
                onNodeWithTag("reader_open_bilibili_button").assertIsDisplayed().performClick()
                onNodeWithTag("en").assertDoesNotExist()
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("subtitle_track_picker").performClick()
                onNodeWithTag("track-en").performClick()
                waitUntil(timeoutMillis = 15000) {
                    onAllNodesWithText("EN-5", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                captureReader("phone-en-130")
                onNodeWithTag("subtitle_cue_timestamp_1").assertIsDisplayed().performClick()
                runOnIdle { assertEquals(listOf(link, "$link&t=9"), launches) }
                runOnIdle { size = DpSize(840.dp, 720.dp) }
                onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                onNodeWithTag("reader_open_bilibili_button").assertIsDisplayed().performClick()
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("subtitle_track_picker").performClick()
                onNodeWithTag("track-en").assertIsSelected()
                runOnIdle { assertEquals(listOf(link, "$link&t=9", link), launches) }
            }
        }
    }

    @Test fun videoModelCanBeChangedWithoutLosingDraftOrContextOnNarrowScreens() {
        val replay = Replay(::asset) { yield() }
        val source = object : ReaderSource by replay {
            override var model: ChatModel? by mutableStateOf(
                ChatModel("https://service.test/v1", "reading-language-model-2026-12", "fixture")
            )
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                runDesktopComposeUiTest(width = 640, height = 720) {
                    var size by mutableStateOf(DpSize(320.dp, 670.dp))
                    val scale = ReadingScale(130) {}
                    setContent {
                        Box(Modifier.requiredSize(size)) {
                            ReaderApp(
                                reader = reader, scale = scale, copy = {}, onBack = {}, onOpenVideo = {},
                                onModels = { source.model = replay.model }
                            )
                        }
                    }
                    waitFor("workspace")
                    onNodeWithTag("question").performTextInput("先保留问题")
                    val model = onNodeWithTag("chat_model_selector")
                    model.assertTextContains("reading-language-model-2026-12").assertIsDisplayed()
                    onNodeWithTag("selected").assertTextEquals("已选 0:00")
                    val context = onNodeWithTag("context").assertIsDisplayed()
                    val send = onNodeWithTag("send").assertIsDisplayed()
                    assertTrue(model.getUnclippedBoundsInRoot().right <= context.getUnclippedBoundsInRoot().left)
                    assertTrue(context.getUnclippedBoundsInRoot().right <= send.getUnclippedBoundsInRoot().left)
                    captureReader("phone-video-model")
                    model.performClick()
                    model.assertTextContains("fixture-model")
                    runOnIdle { size = DpSize(600.dp, 670.dp) }
                    onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                    model.assertIsDisplayed().assertTextContains("fixture-model")
                    val label = onNodeWithText("fixture-model", useUnmergedTree = true).getUnclippedBoundsInRoot()
                    assertTrue("双栏应至少能显示几个模型字符，实际为 $label", label.width >= 44.dp)
                    onNodeWithTag("question").assertTextContains("先保留问题")
                    context.assertIsDisplayed()
                    captureReader("split-video-model")
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    private fun twoPartView(url: String): String? {
        if ("/x/web-interface/view?" !in url) return null
        val meta = asset("meta.json").asObject()
        return """{"code":0,"data":{
            "bvid":"${meta.string("sampleBvid")}","aid":${meta.string("sampleAid")},"title":"双语课程",
            "owner":{"name":"BiliScript"},"pages":[
                {"cid":${meta.string("sampleCid")},"page":1,"part":"导论","duration":461},
                {"cid":${meta.string("sampleCid").toLong() + 1},"page":2,"part":"实例","duration":461}
            ]}}"""
    }

    @Test fun workerPagesSwitchFromCompactMenuToWideChip() {
        val replay = Replay(::asset, fixture = { url, _ -> twoPartView(url) }) { yield() }
        val source = object : ReaderSource by replay {
            override var link: String = replay.link
            override val model: ChatModel? = null
        }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val first = runBlocking { reader.open() }
                assertEquals(listOf("导论", "实例"), first.pages.map { it.title })
                runDesktopComposeUiTest(width = 860, height = 790) {
                    var video by mutableStateOf(first)
                    var size by mutableStateOf(DpSize(320.dp, 670.dp))
                    setContent {
                        Box(Modifier.requiredSize(size)) {
                            ReaderApp(
                                reader = reader, prepared = video, copy = {}, fontSizeScale = 130,
                                onBack = {}, onOpenVideo = {}, onModels = {}, onSelectPage = { page ->
                                    source.link = page.input
                                    video = reader.open()
                                }
                            )
                        }
                    }
                    onNodeWithTag("reader-actions").performClick()
                    onNodeWithTag("reader_multip_button").assertIsDisplayed().performClick()
                    onNodeWithTag("reader_multip_item_2").assertIsDisplayed().performClick()
                    waitUntil(timeoutMillis = 15_000) { video.pageIndex == 2 }
                    runOnIdle {
                        assertNotEquals(first.clipKey, video.clipKey)
                        assertTrue(video.url.endsWith("?p=2"))
                        size = DpSize(840.dp, 720.dp)
                    }
                    onNodeWithTag("reader_multip_button").assertTextContains("P2/2").performClick()
                    onNodeWithTag("reader_multip_item_2").performClick()
                    onNodeWithTag("reader_multip_picker").assertDoesNotExist()
                    onNodeWithText("实例").assertIsDisplayed()
                    val setup = onNodeWithTag("setup-chat").assertIsDisplayed().getUnclippedBoundsInRoot()
                    val list = onNodeWithTag("reader_chat_messages").getUnclippedBoundsInRoot()
                    val center = (list.top + list.bottom) / 2
                    assertTrue(
                        "设置按钮应位于对话空态中央，实际为 $setup，列表为 $list",
                        setup.top < center && setup.bottom > center
                    )
                    captureReader("tablet-part-two")
                    onNodeWithTag("reader_multip_button").performClick()
                    onNodeWithTag("reader_multip_item_1").performClick()
                    waitUntil(timeoutMillis = 15_000) { video.pageIndex == 1 }
                    runOnIdle { assertEquals(first.clipKey, video.clipKey) }
                    onNodeWithTag("reader_multip_button").assertTextContains("P1/2")
                }
            } finally {
                runBlocking { reader.close() }
            }
        }
    }

    @Test fun cancellingOrFailingToOpenAnotherPartLeavesTheCurrentDraftAndSearch() {
        DesktopSession { yield() }.use { host ->
            val first = runBlocking { host.reader.open() }.copy(pages = listOf(
                VideoPageItem("导论", "first", 1), VideoPageItem("实例", "second", 2)
            ))
            val request = CompletableDeferred<Unit>()
            runDesktopComposeUiTest(width = 840, height = 760) {
                setContent {
                    ReaderApp(host.reader, prepared = first, copy = {}, onBack = {}, onOpenVideo = {},
                        onSelectPage = { request.await() })
                }
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("question").performTextInput("第一集草稿")
                onNodeWithTag("reader_multip_button").performClick()
                onNodeWithTag("reader_multip_item_2").performClick()
                waitFor("reader_multip_cancel")
                onNodeWithTag("reader_multip_cancel").performClick()
                onNodeWithTag("question").assertTextContains("第一集草稿")
                onNodeWithTag("reader_multip_button").performClick()
                onNodeWithTag("reader_multip_item_2").performClick()
                waitFor("reader_multip_cancel")
                request.completeExceptionally(IllegalStateException("offline"))
                waitUntil(timeoutMillis = 15_000) {
                    onAllNodesWithText("无法打开 P2", substring = true).fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithTag("reader_multip_button").assertTextContains("P1/2")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithTag("question").assertTextContains("第一集草稿")
            }
        }
    }

    @Test fun subtitleScrollFollowsTheTrackUntilAnExplicitSearchJump() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                val list = onNodeWithTag("reader_subtitles_list")
                list.performScrollToIndex(31)
                onNodeWithTag("subtitle_cue_body_31").assertIsDisplayed()
                onNodeWithTag("en").performClick()
                waitFor("zh")
                list.performScrollToIndex(19)
                onNodeWithTag("subtitle_cue_body_19").assertIsDisplayed()
                onNodeWithTag("zh").performClick()
                waitFor("en")
                onNodeWithTag("subtitle_cue_body_31").assertIsDisplayed()
                onNodeWithTag("en").performClick()
                waitFor("zh")
                onNodeWithTag("subtitle_cue_body_19").assertIsDisplayed()
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
                onNodeWithTag("zh").performClick()
                waitFor("en")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
                onNodeWithTag("subtitle_search_next").performClick()
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
                onNodeWithTag("en").performClick()
                waitFor("zh")
                onNodeWithTag("zh").performClick()
                waitFor("en")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("2/20")
                onNodeWithTag("subtitle_cue_body_3").assertIsDisplayed()
                onNodeWithTag("en").performClick()
                waitFor("zh")
                onNodeWithTag("reader_subtitle_search").performTextReplacement("中文第1段")
                onNodeWithTag("subtitle_search_no_match").assertIsDisplayed()
                onNodeWithTag("zh").performClick()
                waitFor("en")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/1")
                onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
            }
        }
    }

    @Test fun lastSubtitleStaysVisibleAboveActionsUntilTheReaderScrollsAway() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 860, height = 810) {
                var size by mutableStateOf(DpSize(320.dp, 740.dp))
                setContent {
                    Box(Modifier.requiredSize(size)) {
                        DesktopContent(host.reader, fontSizeScale = 130)
                    }
                }
                waitFor("workspace")
                val list = onNodeWithTag("reader_subtitles_list")
                val last = onNodeWithTag("subtitle_cue_body_68")
                list.performScrollToIndex(68)
                last.assertIsDisplayed().performClick()
                onNodeWithTag("subtitle_selection_count").assertIsDisplayed()
                last.assertIsSelected().assertIsDisplayed()
                val capsule = onNodeWithTag("subtitle_selection_capsule")
                assertTrue(last.getUnclippedBoundsInRoot().bottom <= capsule.getUnclippedBoundsInRoot().top)
                captureReader("last-selected-320-large")
                runOnIdle { size = DpSize(600.dp, 740.dp) }
                onNodeWithTag("reader_pane_divider").assertIsDisplayed()
                last.assertIsSelected().assertIsDisplayed()
                assertTrue(last.getUnclippedBoundsInRoot().bottom <= capsule.getUnclippedBoundsInRoot().top)
                list.performScrollToIndex(20)
                onNodeWithTag("subtitle_cue_body_20").assertIsDisplayed()
                runOnIdle { size = DpSize(840.dp, 740.dp) }
                onNodeWithTag("subtitle_cue_body_20").assertIsDisplayed()
                last.assertDoesNotExist()
                onNodeWithTag("subtitle_selection_count").assertIsDisplayed()
            }
        }
    }

    @Test fun selectedSubtitlesKeepDraftAndVideoOrder() {
        val track = Transcript("zh", listOf(
            Cue(7.9, 9.0, " 第一段 "), Cue(9.0, 12.0, "跳过"), Cue(12.0, 14.0, "末段")
        ))
        val video = Video("id", "测试", "", "https://www.bilibili.com/video/av42?from=x&p=2&t=9#test",
            listOf(track), 15.0)
        assertEquals("测试\n[0:07 - 0:14] 第一段\n末段\nhttps://www.bilibili.com/video/av42?p=2&t=7",
            buildSubtitleQuoteDraft(video.clipKey, setOf(2, 0), track.cues) { it.end }?.share(video))
        assertNull(buildSubtitleQuoteDraft(video.clipKey, emptySet(), track.cues) { it.end })
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                var clipboard = ""
                setContent { DesktopContent(host.reader, copy = { clipboard = it }) }
                waitFor("workspace")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("请解释")
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_cue_body_0").performTouchInput { longClick() }
                onNodeWithTag("reader_subtitles_list").performScrollToIndex(45)
                onNodeWithTag("subtitle_cue_body_45").performClick()
                onNodeWithTag("subtitle_selection_count").assertTextEquals("连选 · 已选 46 条")
                onNodeWithTag("subtitle_action_copy").performClick()
                assertTrue(clipboard.contains("中文第1段"))
                onNodeWithTag("subtitle_action_copy_url").performClick()
                assertTrue(clipboard.endsWith("t=0"))
                onNodeWithTag("subtitle_action_ask_ai").performClick()
                onNodeWithTag("question").assertTextContains("请解释")
                onNodeWithTag("reader_chat_quote_banner")
                    .assert(hasAnyDescendant(hasText("引用字幕 · 0:00", substring = true)))
                    .assert(hasAnyDescendant(hasText("中文第1段", substring = true)))
                onNodeWithTag("answer-0").assertDoesNotExist()
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_selection_count").assertDoesNotExist()
                onNodeWithTag("subtitle_cue_body_0").assertIsDisplayed()
            }
        }
    }

    @Test fun workerClipsBecomeClickableAfterTheMarkdownFenceCloses() {
        DesktopSession { yield() }.use { host ->
            val samples = File("../../tests/fixtures/native-widgets/widget-contract.json").readText().asObject()
            val cards = ReaderWidgets(host.reader)
            runDesktopComposeUiTest(width = 390, height = 844) {
                var streaming by mutableStateOf(true)
                var jumped = -1.0
                val open = "~~~biliscript-clips\n" + samples.string("clips")
                setContent {
                    SampleTheme {
                        CompositionLocalProvider(LocalWidgetHost provides cards) {
                            MarkdownView(
                                if (streaming) open else open + "\n~~~",
                                isStreaming = streaming, onJumpToTime = { jumped = it }
                            )
                        }
                    }
                }
                onNodeWithTag("widget_clip_item_0").assertDoesNotExist()
                runOnIdle { streaming = false }
                waitFor("widget_clip_item_0")
                onNodeWithTag("widget_clip_item_0").performClick()
                assertEquals(70.0, jumped, 0.001)
            }
        }
    }

    @Test fun summaryLivesInChatAndKeepsDraftAcrossChapterJump() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("summary-tab").assertDoesNotExist()
                onNodeWithTag("question").performTextInput("保留草稿")
                onNodeWithTag("reader_overview_generate").performClick()
                waitFor("reader_overview_summary_text_0")
                onNodeWithTag("question").assertTextContains("保留草稿")
                onNodeWithTag("reader_overview_summary_text_0").assertTextContains("AI 幻觉", substring = true)
                onNodeWithTag("reader_overview_chapter_jump_1").performScrollTo().performClick()
                waitFor("reader_subtitle_search")
                onNodeWithTag("reader-tab").assertIsSelected()
                onNodeWithTag("subtitle_search_match_count").assertDoesNotExist()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("selected").assert(!hasText("已选 0:00"))
                onNodeWithTag("chat_quick_prompt_0").performScrollTo().performClick()
                waitFor("answer-0")
                // 保留草稿时，流式生成期间也能发送追问。
                waitUntil(timeoutMillis = 15_000) { onAllNodesWithTag("stop").fetchSemanticsNodes().isEmpty() }
                onNodeWithTag("send").assertExists()
                onNodeWithTag("answer-0").assertTextContains("幻觉", substring = true)
                assertTrue(host.replay.messages.toString().contains("核实信息"))
                onNodeWithTag("question").assertTextContains("保留草稿")
                onNodeWithTag("reader_chat_messages").performScrollToIndex(0)
                onNodeWithTag("toggle-overview").performScrollTo().performClick()
                onNodeWithTag("reader_overview_summary_text_0").performScrollTo().assertIsDisplayed()
            }
        }
    }

    @Test fun videoDraftsAndQuotesStayWithTheirPartAndTrackUntilDeletion() {
        DesktopSession { yield() }.use { host ->
            val first = runBlocking { host.reader.open() }
            val second = first.copy(clipKey = "other-part")
            val drafts = ReaderDrafts()
            runDesktopComposeUiTest(width = 390, height = 844) {
                var current by mutableStateOf<Video?>(first)
                setContent {
                    val scope = rememberCoroutineScope()
                    current?.let { clip ->
                        val page = remember(clip) { ReaderSessionState(clip, null, scope, drafts) }
                        ReaderApp(host.reader, retained = page, copy = {}, onBack = {
                            drafts.leave(page)
                            current = null
                        })
                    }
                }
                onNodeWithTag("subtitle_cue_body_0").performClick()
                onNodeWithTag("subtitle_action_ask_ai").performClick()
                onNodeWithTag("question").performTextInput("第一集中文")
                onNodeWithTag("en").performClick()
                onNodeWithTag("question").performTextInput("第一集英文")
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("reader-back").performClick()
                runOnIdle { current = second }
                onNodeWithTag("reader_subtitle_search").assert(!hasText("AI"))
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").assert(!hasText("第一集中文"))
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                onNodeWithTag("question").performTextInput("第二集草稿")
                onNodeWithTag("reader-back").performClick()
                runOnIdle { current = first }
                onNodeWithTag("reader_subtitle_search").assertTextContains("AI")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").assertTextContains("第一集中文")
                onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
                onNodeWithTag("en").performClick()
                onNodeWithTag("question").assertTextContains("第一集英文")
                onNodeWithTag("reader-back").performClick()
                runOnIdle {
                    drafts.forget(first.clipKey)
                    current = first
                }
                onNodeWithTag("reader_subtitle_search").assert(!hasText("AI"))
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").assert(!hasText("第一集中文"))
                onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
                onNodeWithTag("reader-back").performClick()
                runOnIdle { current = second }
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").assertTextContains("第二集草稿")
            }
        }
    }

    @Test fun returningHomeRetainsTheActiveTrackDraftAndAnswer() {
        val frames = Channel<Unit>(2)
        frames.trySend(Unit)
        frames.trySend(Unit)
        DesktopSession { frames.receiveCatching() }.use { host ->
            val clip = runBlocking { host.reader.open() }
            runDesktopComposeUiTest(width = 390, height = 844) {
                var visible by mutableStateOf(true)
                setContent {
                    val holder = rememberSaveableStateHolder()
                    val scope = rememberCoroutineScope()
                    val page = remember { ReaderSessionState(clip, null, scope) }
                    if (visible) holder.SaveableStateProvider("reader") {
                        ReaderApp(host.reader, retained = page, copy = {}, onBack = { visible = false })
                    }
                }
                onNodeWithTag("en").performClick()
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("question").performTextInput("等会再问")
                onNodeWithTag("context").performClick()
                waitFor("answer-0")
                onNodeWithTag("reader-back").performClick()
                onNodeWithTag("workspace").assertDoesNotExist()
                runOnIdle { visible = true }
                waitFor("workspace")
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                onNodeWithTag("question").assertTextContains("等会再问")
                onNodeWithTag("stop").assertIsDisplayed()
                onNodeWithTag("reader-back").performClick()
                frames.close()
                waitUntil(timeoutMillis = 15000) { host.replay.idle }
                runOnIdle { visible = true }
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("EN-5", substring = true)
                onNodeWithTag("answer-1").assertDoesNotExist()
                onNodeWithTag("question").assertTextContains("等会再问")
                assertEquals(0, host.replay.interrupted)
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("reader_subtitles_list").performScrollToIndex(20)
                onNodeWithTag("subtitle_cue_body_20").assertIsDisplayed()
                onNodeWithTag("reader-back").performClick()
                onNodeWithTag("workspace").assertDoesNotExist()
                runOnIdle { visible = true }
                waitFor("reader_subtitles_list")
                onNodeWithTag("subtitle_cue_body_20").assertIsDisplayed()
            }
        }
    }

    @Test fun phonePreservesStreamAndSelectionAcrossTabs() {
        val frames = Channel<Unit>(2)
        frames.trySend(Unit)
        frames.trySend(Unit)
        DesktopSession { frames.receiveCatching() }.use { host ->
            runDesktopComposeUiTest(width = 390,height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("question").assertDoesNotExist()
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithText("20/69 条匹配").assertIsDisplayed()
                onNodeWithTag("subtitle_cue_body_0").performClick()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/phone-reader.png")))
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("example").performClick()
                waitFor("answer-0")
                onNodeWithTag("answer-0").assertTextContains("这条字幕",substring = true)
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithTag("en").assertIsNotEnabled()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("stop").assertIsDisplayed()
                frames.close()
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("20 个阅读段",substring = true)
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/phone-chat.png")))
                onNodeWithTag("reader-tab").performClick()
                onNodeWithTag("en").performClick()
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("answer-0").assertDoesNotExist()
                onNodeWithTag("selected").assertTextEquals("已选 0:09")
                onNodeWithTag("context").performClick()
                waitFor("answer-0")
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("EN-5",substring = true)
            }
        }
    }

    @Test fun searchSwitchSelectAndSend() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 1120,height = 760) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("count").assertTextContains("69 段",substring = true)
                onNodeWithTag("en").performClick()
                onNodeWithTag("count").assertTextContains("51 段",substring = true)
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("EN-1",substring = true)
                onNodeWithTag("zh").performClick()
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("selected").assert(!hasText("已选 0:00"))
                onNodeWithTag("reader_subtitle_search").performTextInput("AI")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/20")
                onNodeWithTag("question").performTextInput("查找 AI")
                onNodeWithTag("send").performClick()
                waitFor("answer-0")
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("20 个阅读段",substring = true)
                onNodeWithTag("question").performClick()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/reader.png")))
            }
        }
    }

    @Test fun translationWaitsForConsentAcrossPaneChangesAndCanBeDeclined() {
        DesktopSession { yield() }.use { host ->
            val original = checkNotNull(host.replay.model)
            host.replay.model = ChatModel(original.baseUrl, original.name, "guarded", true)
            runDesktopComposeUiTest(width = 840, height = 780) {
                var size by mutableStateOf(DpSize(320.dp, 670.dp))
                setContent {
                    Box(Modifier.requiredSize(size)) {
                        DesktopContent(host.reader, fontSizeScale = 130)
                    }
                }
                waitFor("subtitle_translation_toggle")
                onNodeWithTag("subtitle_translation_toggle").performClick()
                waitFor("chat_cost_guard_dialog")
                onNodeWithText("取消").assertIsDisplayed().performClick()
                waitUntil(timeoutMillis = 15_000) {
                    host.reader.costPrompt.value == null &&
                        onAllNodes(hasTestTag("subtitle_translation_toggle") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                }
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("中文第1段", substring = true)
                onNodeWithTag("translated").assertDoesNotExist()
                onNodeWithTag("subtitle_translation_toggle").performClick()
                waitFor("chat_cost_guard_dialog")
                runOnIdle { size = DpSize(840.dp, 740.dp) }
                onNodeWithText("费用确认").assertIsDisplayed()
                onNodeWithText("确认继续").assertIsDisplayed().performClick()
                waitFor("translated")
                onNodeWithTag("translated").assertIsSelected()
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("示例译文", substring = true)
                onNodeWithTag("chat_cost_guard_dialog").assertDoesNotExist()
            }
        }
    }

    @Test fun translationStaysWithItsTrackAndCanBeHidden() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                var clipboard = ""
                setContent { DesktopContent(host.reader, copy = { clipboard = it }) }
                waitFor("subtitle_translation_toggle")
                onNodeWithTag("subtitle_translation_toggle").performClick()
                waitFor("subtitle_language_switch")
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("示例译文", substring = true)
                onNodeWithText("搜索译文", useUnmergedTree = true).assertIsDisplayed()
                onNodeWithTag("subtitle_cue_body_0").performClick()
                onNodeWithTag("subtitle_action_copy").performClick()
                assertTrue(clipboard.startsWith("示例译文 "))
                assertFalse(clipboard.contains("中文第1段"))
                onNodeWithTag("en").performClick()
                onNodeWithTag("subtitle_language_switch").assertDoesNotExist()
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("EN-1", substring = true)
                onNodeWithTag("zh").performClick()
                onNodeWithTag("translated").assertIsSelected()
                onNodeWithTag("original").performClick()
                onNodeWithText("搜索原文", useUnmergedTree = true).assertIsDisplayed()
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("中文第1段", substring = true)
                onNodeWithTag("translated").performClick()
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("示例译文", substring = true)
                onNodeWithTag("reader_subtitle_search").performTextInput("示例译文")
                onNodeWithTag("subtitle_search_match_count").assertTextEquals("1/69")
                onNodeWithTag("original").performClick()
                onNodeWithTag("subtitle_search_no_match").assertExists()
            }
        }
    }

    @Test fun sharingTheTranslatedTrackRequiresConfirmationAndIgnoresSearchFiltering() {
        DesktopSession { yield() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                var file by mutableStateOf<ReaderFile?>(null)
                setContent {
                    ReaderApp(host.reader, copy = {}, export = SubtitleExport(host.reader::subtitleFile) { prepared, save ->
                        assertFalse(save)
                        file = prepared
                    })
                }
                waitFor("subtitle_translation_toggle")
                onNodeWithTag("subtitle_translation_toggle").performClick()
                waitFor("translated")
                onNodeWithTag("reader_subtitle_search").performTextInput("没有这一句")
                onNodeWithTag("subtitle_search_no_match").assertExists()
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("export").performClick()
                onNodeWithTag("export-vtt").performClick().assertIsSelected()
                waitFor("subtitle_export_filename")
                onNodeWithTag("subtitle_export_filename").assertTextContains(".vtt", substring = true)
                runOnIdle { assertNull(file) }
                onNodeWithTag("subtitle_export_share_button").performClick()
                waitUntil(timeoutMillis = 15_000) { file != null }
                val exported = checkNotNull(file)
                assertTrue(exported.name.endsWith(".vtt"))
                assertEquals(69, exported.text.lines().count { " --> " in it })
                assertEquals(69, exported.text.lines().count { "示例译文 " in it })
                assertFalse(exported.text.contains("中文第1段"))
                onNodeWithTag("subtitle_search_no_match").assertExists()
            }
        }
    }

    private class BlockableStream {
        @Volatile var block = false
        val entered = CompletableDeferred<Unit>()

        suspend fun read() {
            if (!block) return yield()
            entered.complete(Unit)
            awaitCancellation()
        }
    }

    @Test fun stoppingRetranslationKeepsTheLastCompleteTrack() {
        val stream = BlockableStream()
        DesktopSession { stream.read() }.use { host ->
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent { DesktopContent(host.reader) }
                waitFor("subtitle_translation_toggle")
                onNodeWithTag("subtitle_translation_toggle").performClick()
                waitFor("subtitle_language_switch")
                stream.block = true
                onNodeWithTag("reader-actions").performClick()
                onNodeWithTag("subtitle_target_lang_picker").performClick()
                onNodeWithTag("translate-ja").performClick()
                waitUntil(timeoutMillis = 15000) { stream.entered.isCompleted }
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("示例译文", substring = true)
                onNodeWithTag("stop-translation").performClick()
                waitFor("subtitle_language_switch")
                onNodeWithTag("translated").assertIsSelected()
                onNodeWithTag("subtitle_cue_body_0").assertTextContains("示例译文", substring = true)
                assertTrue(host.replay.idle)
            }
        }
    }

    @Test fun stopAndRetryFromChat() {
        DesktopSession(pauseAfterFirstEvent()).use { host ->
            runDesktopComposeUiTest(width = 960,height = 640) {
                setContent { DesktopContent(host.reader) }
                waitFor("workspace")
                onNodeWithTag("en").performClick()
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("context").performClick()
                waitFor("answer-0")
                onNodeWithTag("answer-0").assertTextContains("以下是",substring = true)
                onNodeWithTag("stop").assertExists()
                assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(),"png",File("build/partial.png")))
                onNodeWithTag("stop").performClick()
                waitFor("retry-0")
                assertEquals(1,host.replay.interrupted)
                onNodeWithTag("retry-0").performClick()
                waitFor("send")
                onNodeWithTag("answer-0").assertTextContains("EN-",substring = true)
                onNodeWithTag("answer-1").assertDoesNotExist()
                assertFalse(host.replay.messages.any { it.jsonObject.string("role") == "assistant" })
                assertTrue(host.replay.idle)
            }
        }
    }
}
