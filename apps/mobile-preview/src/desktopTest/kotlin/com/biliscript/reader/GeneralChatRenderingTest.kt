package com.biliscript.reader

import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.AiSetupPrompt
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatModelSelector
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.VisualPreferences
import kotlinx.coroutines.runBlocking
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

private val firstChat = ConversationEntry("first", "如何理解数据", "关联不代表因果", "12月26日 10:24", messageCount = 2)
private val secondChat = ConversationEntry("second", "自然笔记", "北方的鸟类迁徙", "12月25日 12:00")

private val longConversation = List(80) { MobileChatTurn("第 ${it + 1} 问", answer = "回答 ${it + 1}，记录时间 01:15。") }

@Composable
private fun VideoSurface(visible: Boolean, content: @Composable () -> Unit) {
    val pages = rememberSaveableStateHolder()
    if (visible) pages.SaveableStateProvider("video", content)
}

private class ChatPage {
    var active by mutableStateOf<ConversationEntry?>(null)
    var items by mutableStateOf(listOf(firstChat, secondChat))
    var configured by mutableStateOf(true)
    var query by mutableStateOf("")
    var busy by mutableStateOf(false)
    var turns by mutableStateOf<Map<String, List<MobileChatTurn>>>(emptyMap())
    val drafts = mutableStateMapOf<String, String>()
    val quotes = mutableStateMapOf<String, ChatQuoteAttachment?>()
    var refreshes = 0
    var setup = false
    var sent = ""
    var edited: Pair<Int, String>? = null
    var retried = -1

    @Composable
    fun Show() {
        val id = active?.id ?: "new"
        GeneralChatWorkspace(
            title = active?.title.orEmpty(),
            items = items,
            currentId = active?.id,
            query = query,
            onQueryChange = { query = it },
            onNew = { active = null },
            onOpen = { active = it },
            itemActions = { item -> ConversationDeleteButton(item) { items = items - item } },
            onOpenHistory = { refreshes++ },
            modifier = Modifier.testTag("chat_page")
        ) {
            MobileChat(
                turns = turns[id].orEmpty(),
                busy = busy,
                draft = ChatComposerDraft(drafts[id].orEmpty(), quotes[id]),
                error = null,
                conversationKey = id,
                onDraft = {
                    drafts[id] = it.text
                    quotes[id] = it.quote
                },
                onSubmit = { sent = it },
                onEdit = { row, text -> edited = row to text },
                onRetry = { retried = it },
                onStop = { busy = false },
                unconfigured = if (configured) null else {
                    { AiSetupPrompt({ setup = true }, actionModifier = Modifier.testTag("chat_setup")) }
                },
                composerAction = {
                    ChatModelSelector("reading-language-model-2026-12", busy, onClick = { setup = true })
                }
            )
        }
    }
}

@OptIn(ExperimentalTestApi::class)
class GeneralChatRenderingTest {
    private fun ComposeUiTest.capture(name: String) {
        val file = File("build/reports/chat-screenshots/$name.png")
        file.parentFile.mkdirs()
        val bitmap = onNodeWithTag("chat_page").captureToImage().toAwtImage()
        assertTrue(ImageIO.write(bitmap, "png", file))
    }

    @Test fun generalChatKeepsTheComposerAboveNavigationWithoutVideoToolsOrUnavailableFeatures() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val page = ChatPage()
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL, 130) {
                    CompositionLocalProvider(LocalBottomOverlayPadding provides 72.dp) { page.Show() }
                }
            }
            onNodeWithTag("unified_chat_top_title").assertTextEquals("新聊天")
            onNodeWithText("有什么可以帮你？").assertIsDisplayed()
            onNodeWithText("查询收藏", substring = true).assertDoesNotExist()
            onNodeWithTag("selected").assertDoesNotExist()
            onNodeWithTag("context").assertDoesNotExist()
            onNodeWithTag("state").assertDoesNotExist()
            onNodeWithTag("example").assertDoesNotExist()
            onNodeWithTag("reader_overview_generate").assertDoesNotExist()
            onNodeWithTag("send").assertIsNotEnabled()
            val bottom = onNodeWithTag("reader_chat_input_bar").fetchSemanticsNode().boundsInRoot.bottom
            assertTrue(bottom <= 640 - 72)
            onNodeWithTag("chat_model_selector").assertIsDisplayed().performClick()
            runOnIdle {
                assertTrue(page.setup)
                page.setup = false
            }
            capture("general-320-editorial-light")
            onNodeWithTag("question").performTextInput("如何整理阅读材料？")
            onNodeWithTag("send").performClick()
            runOnIdle {
                assertEquals("如何整理阅读材料？", page.sent)
                page.configured = false
            }
            onNodeWithTag("send").assertDoesNotExist()
            onNodeWithTag("chat_model_selector").assertDoesNotExist()
            onNodeWithText("还没有配置 AI 平台").assertIsDisplayed()
            onNodeWithTag("chat_setup").performClick()
            runOnIdle { assertTrue(page.setup) }
        }
    }

    @Test fun flymeLightSegmentDrawer() = segmentDrawer(ReaderThemeMode.LIGHT, ReaderPalette.FLYME)
    @Test fun flymeDarkSegmentDrawer() = segmentDrawer(ReaderThemeMode.DARK, ReaderPalette.FLYME)
    @Test fun editorialLightSegmentDrawer() = segmentDrawer(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL)
    @Test fun editorialDarkSegmentDrawer() = segmentDrawer(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL)

    private fun segmentDrawer(mode: ReaderThemeMode, palette: ReaderPalette) {
        val now = System.currentTimeMillis()
        val entries = generalSegmentEntries(listOf(
            GeneralSegmentMessage("second", "user", "自然笔记", now - 86_400_000L),
            GeneralSegmentMessage("second", "assistant", "北方的鸟类迁徙", now - 86_400_000L),
            GeneralSegmentMessage("first", "user", "如何理解数据？举个例子", now - 172_800_000L),
            GeneralSegmentMessage("first", "assistant", "**关联**不代表因果", now - 172_800_000L),
            GeneralSegmentMessage("first", "user", "补充统计方法", now)
        )) { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString() }
        val page = ChatPage().apply {
            items = entries
            active = entries.single { it.id == "first" }
        }
        runDesktopComposeUiTest(width = 360, height = 760) {
            setContent { SampleTheme(mode, palette) { page.Show() } }
            val menu = onNodeWithTag("unified_chat_drawer_button").fetchSemanticsNode().boundsInRoot
            val newChat = onNodeWithTag("unified_chat_new_button").fetchSemanticsNode().boundsInRoot
            val title = onNodeWithTag("unified_chat_top_title").assertTextEquals("如何理解数据？")
            val titleBounds = title.fetchSemanticsNode().boundsInRoot
            assertTrue(menu.right <= titleBounds.left && titleBounds.right <= newChat.left)
            onNodeWithTag("unified_chat_drawer_search").assertDoesNotExist()
            onNodeWithTag("unified_chat_drawer_button").performSemanticsAction(SemanticsActions.OnClick)
            onNodeWithContentDescription("收起侧栏").assertIsDisplayed()
            onNodeWithText("最近").assertIsDisplayed()
            val today = onNodeWithText("今天").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            val yesterday = onNodeWithText("昨天").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            val resumed = onNodeWithTag("unified_chat_item_first").assertIsSelected().assertTextContains("关联不代表因果")
                .fetchSemanticsNode().boundsInRoot
            assertTrue(today.bottom <= resumed.top && resumed.bottom <= yesterday.top)
            onNodeWithText("3 条消息").assertIsDisplayed()
            capture("general-drawer-360-${palette.name.lowercase()}-${mode.name.lowercase()}")
            onNodeWithTag("unified_chat_drawer_search").performTextInput("统计   因果")
            onNodeWithTag("unified_chat_item_first").assertIsDisplayed()
            onNodeWithTag("unified_chat_item_second").assertDoesNotExist()
            onNodeWithTag("drawer_new_conversation").performClick()
            onNodeWithTag("chat_empty_general").assertIsDisplayed()
            runOnIdle {
                assertEquals("", page.query)
                assertEquals(entries, page.items)
                assertNull(page.active)
            }
        }
    }

    @Test fun videoDrawerSharesTheGeneralLayoutAndKeepsTheSelectedCue() {
        DesktopSession {}.use { host ->
            val clip = runBlocking { host.reader.open() }
            val active = firstChat.copy(videoKey = clip.clipKey)
            runDesktopComposeUiTest(width = 320, height = 700) {
                var query by mutableStateOf("")
                var chosen = ""
                var created = false
                setContent {
                    SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) {
                        GeneralChatWorkspace(
                            title = "", items = listOf(active, secondChat.copy(videoKey = "other")), currentId = active.id,
                            query = query, onQueryChange = { query = it }, onOpen = { chosen = it.id },
                            videoKey = clip.clipKey, onNew = { created = true }, itemActions = {}
                        ) {
                            ReaderApp(host.reader, prepared = clip, copy = {}, onBack = {}, fontSizeScale = 130)
                        }
                    }
                }
                onNodeWithTag("reader-back").assertIsDisplayed()
                onNodeWithTag("subtitle_cue_body_1").performClick()
                onNodeWithTag("unified_chat_drawer_button").performClick()
                onNodeWithText("当前视频").assertDoesNotExist()
                onNodeWithText("对话历史").assertDoesNotExist()
                onNodeWithText("新聊天").assertIsDisplayed()
                onNodeWithContentDescription("收起侧栏").assertIsDisplayed()
                onNodeWithTag("unified_chat_item_first").assertIsSelected()
                onNodeWithTag("unified_chat_item_second").assertIsDisplayed()
                onNodeWithTag("unified_chat_drawer_search").performTextInput("数据")
                onNodeWithTag("unified_chat_item_second").assertDoesNotExist()
                onNodeWithTag("unified_chat_item_first").performClick()
                runOnIdle { assertEquals(firstChat.id, chosen) }
                onNodeWithTag("unified_chat_drawer_button").performClick()
                onNodeWithTag("unified_chat_item_second").assertIsDisplayed()
                onNodeWithTag("unified_chat_drawer_close").performClick()
                onNodeWithTag("chat-tab").performClick()
                onNodeWithTag("selected").assertTextContains("0:09", substring = true)
                onNodeWithTag("unified_chat_drawer_button").performClick()
                onNodeWithTag("drawer_new_conversation").performClick()
                runOnIdle { assertTrue(created) }
            }
        }
    }

    @Test fun drawerKeepsANormalizedBodyMatchOnlyWhileItsSearchIsCurrent() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val keyword = "北方的   鸟类"
            val page = ChatPage()
            setContent { SampleTheme { page.Show() } }
            onNodeWithTag("unified_chat_drawer_button").performClick()
            onNodeWithTag("unified_chat_drawer_search").performTextInput(keyword)
            runOnIdle {
                page.items = listOf(firstChat, secondChat.copy(
                    excerpt = "最新一轮", dateLabel = "昨天", searchText = "自然笔记\n最新一轮", matchedQuery = keyword
                ))
            }
            onNodeWithTag("unified_chat_item_second").assertIsDisplayed()
            onNodeWithTag("unified_chat_item_first").assertDoesNotExist()
            onNodeWithTag("unified_chat_drawer_search").performTextReplacement("数据")
            onNodeWithTag("unified_chat_item_second").assertDoesNotExist()
            onNodeWithTag("unified_chat_item_first").performClick()
            runOnIdle { assertEquals(firstChat.id, page.active?.id) }
        }
    }

    @Test fun openingHistorySearchesConversationTextWithoutCarryingDraftQuoteOrEditAcrossSessions() {
        runDesktopComposeUiTest(width = 390, height = 844) {
            val page = ChatPage().apply {
                active = firstChat
                turns = mapOf(
                    firstChat.id to listOf(MobileChatTurn("什么是相关性？", answer = "关联不代表因果")),
                    secondChat.id to listOf(MobileChatTurn("何时迁徙？", answer = "秋天"))
                )
            }
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) { page.Show() }
            }
            onNodeWithTag("question").performTextInput("继续说明")
            onNodeWithTag("answer-0").performTouchInput { longClick() }
            onNodeWithTag("chat_msg_menu_select_answer-0").performClick()
            onNodeWithTag("chat_selection_quote").performClick()
            onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
            capture("general-quote-390-flyme-light")
            onNodeWithTag("chat_msg_user_menu_question-0").performTouchInput { longClick() }
            onNodeWithTag("chat_msg_edit_question-0").performClick()
            onNodeWithTag("chat_msg_edit_input_question-0").performTextReplacement("暂未提交")
            onNodeWithTag("unified_chat_drawer_button").performClick()
            onNodeWithTag("unified_chat_history_drawer").assertIsDisplayed()
            capture("general-drawer-390-flyme-light")
            onNodeWithTag("unified_chat_drawer_search").performTextInput("迁徙")
            onNodeWithTag("unified_chat_item_first").assertDoesNotExist()
            onNodeWithTag("unified_chat_item_second").performClick()
            onNodeWithTag("unified_chat_top_title").assertTextEquals(secondChat.title)
            onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
            onNodeWithTag("chat_msg_edit_input_question-0").assertDoesNotExist()
            onNodeWithTag("question").performTextInput("下一轮")
            runOnIdle {
                assertEquals("", page.query)
                assertEquals(1, page.refreshes)
                assertEquals("下一轮", page.drafts[secondChat.id])
            }
            onNodeWithTag("unified_chat_drawer_button").performClick()
            onNodeWithTag("unified_chat_item_first").performClick()
            onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
            onNodeWithTag("question").assertTextContains("继续说明")
            onNodeWithTag("unified_chat_new_button").performClick()
            onNodeWithTag("unified_chat_top_title").assertTextEquals("新聊天")
            onNodeWithTag("reader_chat_quote_banner").assertDoesNotExist()
            onNodeWithTag("unified_chat_drawer_button").performClick()
            onNodeWithTag("unified_chat_delete_second").performClick()
            onNodeWithTag("unified_chat_item_second").assertDoesNotExist()
            onNodeWithTag("unified_chat_drawer_close").performClick()
            onNodeWithTag("unified_chat_history_drawer").assertIsNotDisplayed()
            onNodeWithTag("chat_empty_general").assertIsDisplayed()
            runOnIdle {
                assertNull(page.active)
                assertEquals(3, page.refreshes)
                assertEquals(listOf(firstChat), page.items)
            }
        }
    }

    @Test fun repeatedOverviewRequestsLeaveScrollingAndPendingQuestionsIntact() {
        runDesktopComposeUiTest(width = 390, height = 740) {
            var request by mutableLongStateOf(0L)
            var visible by mutableStateOf(true)
            var turns by mutableStateOf(longConversation)
            var draft by mutableStateOf(ChatComposerDraft())
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    VideoSurface(visible) {
                        MobileChat(
                            turns, false, draft, null, "video",
                            onDraft = { draft = it },
                            onSubmit = {
                                turns = turns + MobileChatTurn(it, answer = "已续问")
                                draft = draft.cleared()
                            },
                            onEdit = { _, _ -> }, onStop = {}, onRetry = {},
                            video = VideoChatContext(
                                9.0, "中文", "回看概览", onAsk = {}, onJump = {},
                                overview = { Text("视频概览", Modifier.testTag("video_overview")) },
                                overviewRequest = request
                            )
                        )
                    }
                }
            }
            onNodeWithTag("answer-79").assertIsDisplayed()
            runOnIdle { request++ }
            onNodeWithTag("video_overview").assertIsDisplayed()
            onNodeWithTag("reader_chat_messages").performScrollToIndex(32)
            onNodeWithTag("question").performTextInput("继续提问")
            onNodeWithTag("answer-15").assertIsDisplayed()
            onNodeWithTag("video_overview").assertDoesNotExist()
            runOnIdle { visible = false }
            onNodeWithTag("question").assertDoesNotExist()
            runOnIdle { visible = true }
            onNodeWithTag("answer-15").assertIsDisplayed()
            runOnIdle { visible = false }
            onNodeWithTag("question").assertDoesNotExist()
            runOnIdle {
                request++
                visible = true
            }
            onNodeWithTag("video_overview").assertIsDisplayed()
            onNodeWithTag("question").assertTextContains("继续提问")
            onNodeWithTag("send").performClick()
            onNodeWithTag("answer-80").assertTextContains("已续问").assertIsDisplayed()
            runOnIdle { assertEquals("继续提问", turns.last().question) }
        }
    }

    @Test fun longConversationUsesTheSameEditingRetryAndStopControlsInHighContrast() {
        runDesktopComposeUiTest(width = 840, height = 740) {
            val page = ChatPage().apply {
                active = firstChat
                turns = mapOf(firstChat.id to longConversation)
            }
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME) {
                    CompositionLocalProvider(
                        LocalVisualPreferences provides VisualPreferences(highContrast = true, reducedMotion = true)
                    ) { page.Show() }
                }
            }
            onNodeWithTag("answer-79").assertTextContains("01:15", substring = true)
            onNodeWithTag("chat_messages_top_fade").assertDoesNotExist()
            onNodeWithTag("chat_msg_regenerate_answer-79").performClick()
            runOnIdle {
                assertEquals(79, page.retried)
                page.busy = true
            }
            onNodeWithTag("question").performTextInput("保留草稿")
            onNodeWithTag("stop").performClick()
            onNodeWithTag("reader_chat_messages").performScrollToIndex(0)
            onNodeWithTag("chat_messages_bottom_fade").assertDoesNotExist()
            onNodeWithTag("chat_msg_user_menu_question-0").performTouchInput { longClick() }
            onNodeWithTag("chat_msg_edit_question-0").performClick()
            onNodeWithTag("chat_msg_edit_input_question-0").performTextReplacement("修改提问")
            onNodeWithTag("chat_msg_edit_submit_question-0").performClick()
            onNodeWithTag("question").assertTextContains("保留草稿")
            runOnIdle {
                assertFalse(page.busy)
                assertEquals(0 to "修改提问", page.edited)
            }
        }
    }
}
