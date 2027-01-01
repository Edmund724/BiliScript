package com.biliscript.reader

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.text.AnnotatedString
import com.biliscript.mobile.chat.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.*
import org.junit.Test

private class QueuePage {
    var conversation by mutableStateOf("first")
    var draft by mutableStateOf(ChatComposerDraft())
    var busy by mutableStateOf(true)
    var blocked by mutableStateOf(false)
    var steerByDefault by mutableStateOf(false)
    var sendOnEnter by mutableStateOf(true)
    val queues = ChatFollowUps<String> { pending, current -> pending == current }
    val queue get() = queues.forConversation("clip", conversation)
    val sent = mutableListOf<ChatComposerDraft>()
    var edited: Triple<Int, Int, String>? = null
    var retry: Int? = null
    var turns by mutableStateOf(listOf(MobileChatTurn("第一问", answer = "正在回答")))

    private fun accept(steer: Boolean) {
        queue.enqueue(ChatFollowUp("zh", draft, steer))
        draft = draft.cleared()
    }

    @Composable
    fun Show(video: Boolean = false) {
        val clip = if (video) VideoChatContext(
            12.25, "中文字幕", "测试视频", onAsk = {}, onJump = {}
        ) else null
        val attachments = ChatAttachmentActions(
            images = draft.images, attachments = draft.attachments,
            onImagesChange = { draft = draft.copy(images = it) },
            onAttachmentsChange = { draft = draft.copy(attachments = it) },
            onPickImages = null, onPickFiles = { draft = draft.copy(attachments = listOf(file)) }, maxFiles = 1
        )
        val actions = ChatFollowUpActions(queue, steerByDefault, ::accept) {
            if (!busy) queue.next()?.let { first -> sent.addAll(queue.takeNext(first).map { it.draft }) }
        }
        MobileChat(
            turns, busy, draft, null, conversation,
            onDraft = { draft = it },
            onSubmit = { sent += draft.copy(text = it); draft = draft.cleared() },
            onEdit = { row, text -> edited = Triple(row, 0, text) },
            onStop = { queue.pause(); busy = false },
            onRetry = { retry = it },
            modifier = Modifier.testTag("queue_page"), video = clip, blocked = blocked,
            composerAction = { ChatModelSelector("双语模型", busy, {}) },
            attachmentActions = attachments, followUps = actions, sendOnEnter = sendOnEnter,
            onEditFollowUp = { row, index, text -> edited = Triple(row, index, text) }
        )
    }

    companion object {
        val file = ChatTextAttachment("file", "笔记.md", "text/markdown", 6L, "笔记")
    }
}

@OptIn(ExperimentalTestApi::class)
class ChatFollowUpsTest {
    @Test fun newChatCommandBypassesTheQueueWhileQuotedTextCanQueue() = runDesktopComposeUiTest(
        width = 390, height = 760
    ) {
        val page = QueuePage()
        setContent { SampleTheme { page.Show() } }
        onNodeWithTag("question").performTextInput(" /NEW ")
        onNodeWithTag("send").assertContentDescriptionEquals("发送提问").performClick()
        runOnIdle {
            assertTrue(page.busy)
            assertTrue(page.queue.items.isEmpty())
            assertEquals(" /NEW ", page.sent.single().text)
            page.draft = page.sent.single().copy(quote = ChatQuoteAttachment("引用原文"))
        }
        onNodeWithTag("stop").assertIsDisplayed()
        onNodeWithTag("send").assertContentDescriptionEquals("排队").performClick()
        runOnIdle { assertEquals("引用原文", page.queue.items.single().draft.quote?.text) }
    }

    @Test fun immediateMessagesBatchOnlyCompatiblePlainTextWithoutOvertakingAnEdit() {
        val queue = ChatFollowUpQueue<String> { pending, active -> pending == active }
        val actions = ChatFollowUpActions(queue, false, {}, {})
        val normal = ChatFollowUp("zh", ChatComposerDraft("按序发"), steer = false)
        val first = ChatFollowUp("zh", ChatComposerDraft("追加甲"), steer = true)
        val second = ChatFollowUp("zh", ChatComposerDraft("追加乙"), steer = true)
        val changed = ChatFollowUp("en", ChatComposerDraft("英文轨"), steer = true)
        val quoted = ChatFollowUp("en", ChatComposerDraft(quote = ChatQuoteAttachment("引文")), steer = true)
        val file = ChatFollowUp("en", ChatComposerDraft(attachments = listOf(QueuePage.file)), steer = true)
        val image = ChatFollowUp("en", ChatComposerDraft(images = listOf(
            ChatImageAttachment("image", "图.png", "image/png", "data:image/png;base64,AA==", 1L)
        )), steer = true)
        val command = ChatFollowUp("en", ChatComposerDraft("  /help"), steer = true)
        queue.enqueue(normal)
        queue.enqueue(first)
        queue.enqueue(second)
        queue.enqueue(changed)
        queue.enqueue(quoted)
        queue.enqueue(file)
        queue.enqueue(image)
        queue.enqueue(command)
        actions.startEditing(normal)
        assertNull(queue.next())
        assertTrue(queue.takeSteers("zh").isEmpty())
        val editing = queue.items.first()
        checkNotNull(editing.editing).setTextAndPlaceCursorAtEnd("已修改")
        actions.saveEdit(editing)
        assertEquals(listOf(first, second), queue.takeSteers("zh"))
        assertEquals(changed, queue.next())
        assertEquals(listOf(changed), queue.takeNext(changed))
        assertTrue(queue.takeSteers("en").isEmpty())
        assertEquals(listOf(quoted), queue.takeNext(quoted))
        assertEquals(listOf(file), queue.takeNext(file))
        assertEquals(listOf(image), queue.takeNext(image))
        assertEquals(listOf(command), queue.takeNext(command))
        assertEquals("已修改", checkNotNull(queue.next()).draft.text)
        assertEquals(normal.id, checkNotNull(queue.next()).id)
    }

    @Test fun videoQuoteAndFilesSurviveEditingStopAndConversationChanges() = runDesktopComposeUiTest(
        width = 320, height = 740
    ) {
        val page = QueuePage()
        val quote = ChatQuoteAttachment("保留引用", startSec = 12.25)
        page.draft = ChatComposerDraft("保留问题", quote, attachments = listOf(QueuePage.file))
        setContent { SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 130) { page.Show(video = true) } }
        onNodeWithTag("send").assertContentDescriptionEquals("排队")
        onNodeWithTag("reader_chat_send_opposite").assertContentDescriptionEquals("立即发送")
        onNodeWithTag("send").performTouchInput { click() }
        onNodeWithTag("chat_follow_ups").assertIsDisplayed()
        onNodeWithContentDescription("编辑待发消息").performTouchInput { click() }
        onNodeWithTag("chat_follow_up_edit").performTextReplacement("改动问题")
        onNodeWithTag("stop").performTouchInput { click() }
        onNodeWithText("继续发送").assertIsDisplayed()
        runOnIdle { page.conversation = "second" }
        onNodeWithTag("chat_follow_ups").assertDoesNotExist()
        runOnIdle { page.conversation = "first" }
        onNodeWithTag("chat_follow_up_edit").assertTextContains("改动问题")
        onNodeWithTag("question").performTextInput("保留新草稿")
        onNodeWithContentDescription("保存修改").performTouchInput { click() }
        onNodeWithTag("chat_follow_up_edit").assertDoesNotExist()
        runOnIdle {
            assertTrue(page.sent.isEmpty())
            assertEquals(1, page.queue.items.size)
            assertEquals("改动问题", page.queue.items.single().draft.text)
            assertTrue(page.queue.items.single().paused)
        }
        val before = File("build/reports/chat-screenshots/paused-composer.png")
        before.parentFile.mkdirs()
        assertTrue(ImageIO.write(onNodeWithTag("queue_page").captureToImage().toAwtImage(), "png", before))
        onNodeWithText("继续发送").assertIsDisplayed().performTouchInput { click() }
        runOnIdle {
            assertFalse(page.busy)
            assertEquals(1, page.sent.size)
            assertEquals(0, page.queue.items.size)
        }
        onNodeWithTag("chat_follow_ups").assertDoesNotExist()
        onNodeWithTag("question").assertTextContains("保留新草稿")
        runOnIdle {
            val sent = page.sent.single()
            assertEquals("改动问题", sent.text)
            assertEquals(quote, sent.quote)
            assertEquals(listOf(QueuePage.file), sent.attachments)
        }
    }

    @Test fun keyboardAndOppositeButtonSubmitExactlyTheLatestDraft() = runDesktopComposeUiTest(
        width = 360, height = 760
    ) {
        val page = QueuePage()
        setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Show() } }
        val input = onNodeWithTag("question")
        val actions = input.fetchSemanticsNode().config
        runOnIdle {
            assertTrue(checkNotNull(actions[SemanticsActions.InsertTextAtCursor].action)(AnnotatedString("同帧发送")))
            assertTrue(checkNotNull(actions[SemanticsActions.OnImeAction].action)())
        }
        onNodeWithTag("chat_follow_ups").assertIsDisplayed()
        input.performTextInput("优先发")
        onNodeWithTag("reader_chat_send_opposite").performTouchInput { click() }
        runOnIdle { page.steerByDefault = true }
        input.performTextInput("继续发")
        onNodeWithTag("send").assertContentDescriptionEquals("立即发送")
        onNodeWithTag("reader_chat_send_opposite").assertContentDescriptionEquals("排队")
        val file = File("build/reports/chat-screenshots/queued-composer.png")
        file.parentFile.mkdirs()
        assertTrue(ImageIO.write(onNodeWithTag("queue_page").captureToImage().toAwtImage(), "png", file))
        onNodeWithTag("send").performTouchInput { click() }
        runOnIdle {
            assertEquals(listOf("同帧发送", "优先发", "继续发"), page.queue.items.map { it.draft.text })
            assertEquals(listOf(false, true, true), page.queue.items.map { it.steer })
        }
        onNodeWithContentDescription("改为立即发送").performTouchInput { click() }
        runOnIdle {
            val batch = page.queue.takeNext(checkNotNull(page.queue.next()))
            assertEquals(listOf("同帧发送", "优先发", "继续发"), batch.map { it.draft.text })
            assertFalse(page.draft.hasPayload)
        }
    }

    @Test fun physicalKeysRespectNewlinesAndAlternateQueueOrder() = runDesktopComposeUiTest(
        width = 390, height = 760
    ) {
        val page = QueuePage()
        page.sendOnEnter = false
        setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Show(video = true) } }
        val input = onNodeWithTag("question")
        input.performTextInput("首行")
        input.performKeyInput { pressKey(Key.Enter) }
        input.performTextInput("次行")
        runOnIdle {
            assertEquals("首行\n次行", page.draft.text)
            assertTrue(page.queue.items.isEmpty())
        }
        input.performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.Enter)
            keyUp(Key.CtrlLeft)
        }
        runOnIdle {
            assertEquals("首行\n次行", page.queue.items.single().draft.text)
            assertFalse(page.queue.items.single().steer)
        }
        input.performTextInput("追加")
        input.performKeyInput {
            keyDown(Key.CtrlLeft)
            keyDown(Key.ShiftLeft)
            pressKey(Key.Enter)
            keyUp(Key.ShiftLeft)
            keyUp(Key.CtrlLeft)
        }
        runOnIdle {
            assertEquals("追加", page.queue.items.last().draft.text)
            assertTrue(page.queue.items.last().steer)
            page.steerByDefault = true
            page.sendOnEnter = true
        }
        input.performTextInput("排队")
        input.performKeyInput {
            keyDown(Key.MetaLeft)
            keyDown(Key.ShiftLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.ShiftLeft)
            keyUp(Key.MetaLeft)
        }
        input.performTextInput("优先")
        input.performKeyInput { pressKey(Key.Enter) }
        runOnIdle {
            assertEquals(listOf("首行\n次行", "追加", "排队", "优先"), page.queue.items.map { it.draft.text })
            assertEquals(listOf(false, true, false, true), page.queue.items.map { it.steer })
            assertFalse(page.draft.hasPayload)
        }
    }

    @Test fun editingWithCommandEnterKeepsComposerQuoteAndDraftSeparate() = runDesktopComposeUiTest(
        width = 390, height = 760
    ) {
        val page = QueuePage()
        val quote = ChatQuoteAttachment("只发引用")
        page.draft = ChatComposerDraft(quote = quote)
        page.sendOnEnter = false
        page.busy = false
        setContent { SampleTheme(ReaderThemeMode.DARK) { page.Show() } }
        onNodeWithTag("chat_msg_user_menu_question-0").performTouchInput { longClick() }
        onNodeWithTag("chat_msg_edit_question-0").performTouchInput { click() }
        val edit = onNodeWithTag("chat_msg_edit_input_question-0")
        edit.performTextClearance()
        edit.performTextInput("重发")
        edit.performKeyInput { pressKey(Key.Enter) }
        edit.performTextInput("第二行")
        edit.performKeyInput {
            keyDown(Key.MetaLeft)
            pressKey(Key.Enter)
            keyUp(Key.MetaLeft)
        }
        runOnIdle {
            assertEquals(Triple(0, 0, "重发\n第二行"), page.edited)
            assertTrue(page.sent.isEmpty())
            assertEquals(quote, page.draft.quote)
            page.blocked = true
        }
        val input = onNodeWithTag("question")
        input.performTouchInput { click() }
        input.performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.CtrlLeft)
        }
        runOnIdle {
            assertTrue(page.sent.isEmpty())
            assertEquals(quote, page.draft.quote)
            page.blocked = false
        }
        input.performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.CtrlLeft)
        }
        runOnIdle {
            assertEquals(quote, page.sent.single().quote)
            assertFalse(page.draft.hasPayload)
        }
    }

    @Test fun selectionSurvivesScrollingButClosesOnAnOutsideTap() = runDesktopComposeUiTest(
        width = 390, height = 760
    ) {
        val page = QueuePage()
        page.busy = false
        page.turns = listOf(
            MobileChatTurn("开头", answer = "很长的历史回答，保留前面的阅读位置。\n\n".repeat(40)),
            MobileChatTurn("最后一问", answer = "## 核心结论\n\n保留这段话。")
        )
        page.draft = ChatComposerDraft("原草稿")
        setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Show(video = true) } }
        val messages = onNodeWithTag("reader_chat_messages")
        messages.performScrollToIndex(3)
        val reply = onNodeWithTag("answer-1")
        val select = onNodeWithTag("chat_msg_menu_select_answer-1")
        val toolbar = onNodeWithTag("chat_selection_toolbar")
        reply.performTouchInput { longClick() }
        select.performTouchInput { click() }
        toolbar.assertIsDisplayed()
        val copyBounds = onNodeWithTag("chat_selection_copy").assertIsDisplayed().fetchSemanticsNode().boundsInWindow
        val selectAllBounds = onNodeWithTag("chat_selection_select_all").assertIsDisplayed().fetchSemanticsNode().boundsInWindow
        val quoteBounds = onNodeWithTag("chat_selection_quote").assertIsDisplayed().fetchSemanticsNode().boundsInWindow
        assertTrue("工具栏顺序应为 复制 / 全选 / 引用", copyBounds.left < selectAllBounds.left && selectAllBounds.left < quoteBounds.left)
        val body = onNodeWithTag("chat_msg_body_answer-1")
        val before = body.getUnclippedBoundsInRoot().top
        val toolbarTop = toolbar.fetchSemanticsNode().boundsInWindow.top
        messages.performTouchInput { swipeDown(startY = height * .20f, endY = height * .31f) }
        assertTrue(body.getUnclippedBoundsInRoot().top > before)
        val scrolledTop = toolbar.fetchSemanticsNode().boundsInWindow.top
        assertTrue("选择工具栏应跟随正文滚动 $toolbarTop → $scrolledTop", scrolledTop > toolbarTop)
        toolbar.assertIsDisplayed()
        onNodeWithTag("state").performTouchInput { click() }
        toolbar.assertDoesNotExist()
        runOnIdle { assertEquals(ChatComposerDraft("原草稿"), page.draft) }
        messages.performScrollToIndex(3)
        reply.performTouchInput { longClick() }
        select.performTouchInput { click() }
        onNodeWithTag("chat_selection_select_all").performTouchInput { click() }
        toolbar.assertIsDisplayed()
        onNodeWithTag("chat_selection_quote").performTouchInput { click() }
        toolbar.assertDoesNotExist()
        onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
        runOnIdle {
            assertEquals("原草稿", page.draft.text)
            val quote = checkNotNull(page.draft.quote)
            assertEquals("assistant", quote.sourceRole)
            assertTrue(quote.text.contains("核心结论"))
            assertTrue(quote.text.contains("保留这段话"))
        }
    }

    @Test fun secondaryQuestionsRemainIndividuallyEditableAndShareOneReply() = runDesktopComposeUiTest(
        width = 390, height = 850
    ) {
        val page = QueuePage()
        page.busy = false
        page.turns = listOf(MobileChatTurn(
            "首问", answer = "共同回复", stopped = true, quote = ChatQuoteAttachment("参考"),
            followUpQuestions = listOf("追加甲", "追加乙")
        ))
        setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Show() } }
        onNodeWithTag("chat_msg_quote_question-0", useUnmergedTree = true).assertExists()
        onNodeWithTag("chat_msg_quote_question-0-1", useUnmergedTree = true).assertDoesNotExist()
        onNodeWithTag("chat_msg_user_menu_question-0-2").assertTextContains("追加乙")
        onNodeWithTag("chat_msg_user_menu_question-0-1").performTouchInput { longClick() }
        onNodeWithTag("chat_msg_edit_question-0-1").performTouchInput { click() }
        onNodeWithTag("chat_msg_edit_input_question-0-1").performTextReplacement("修改后的追加")
        onNodeWithTag("chat_msg_edit_submit_question-0-1").performTouchInput { click() }
        runOnIdle { assertEquals(Triple(0, 1, "修改后的追加"), page.edited) }
        onNodeWithTag("answer-0").assertExists()
        onNodeWithTag("retry-0").performTouchInput { click() }
        runOnIdle { assertEquals(0, page.retry) }
    }
}
