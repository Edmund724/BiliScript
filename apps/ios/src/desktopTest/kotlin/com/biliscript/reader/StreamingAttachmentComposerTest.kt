package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatImageAttachment
import com.biliscript.mobile.chat.ChatImageDecoder
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import kotlin.io.encoding.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.jetbrains.skia.Image
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class StreamingAttachmentComposerTest {
    private class Session : AttachmentPicker {
        val started = CompletableDeferred<Unit>()
        val response = CompletableDeferred<Unit>()
        val selected = CompletableDeferred<Unit>()
        var visible by mutableStateOf(true)
        lateinit var chat: ChatState

        suspend fun read(reply: Int) {
            if (reply == 1) {
                started.complete(Unit)
                response.await()
            }
        }

        override suspend fun <T> withTextReader(block: suspend Reader.() -> T) =
            withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform, block)

        override val decode: ChatImageDecoder = { url, _ ->
            Image.makeFromEncoded(Base64.decode(url.substringAfter(','))).toComposeImageBitmap()
        }

        override suspend fun images(remaining: Int): List<Result<ChatImageAttachment>> {
            selected.await()
            val bytes = File("sample/logo.png").readBytes()
            val image = ChatImageAttachment("page", "图标.png", "image/png",
                "data:image/png;base64," + Base64.encode(bytes), bytes.size.toLong())
            return listOf(Result.success(image))
        }

        override suspend fun files(remaining: Int, maxBytes: Int) = listOf(
            Result.success(PickedFile("笔记.md", "text/markdown", "第一段📚\r\n第二段".encodeToByteArray()))
        )
    }

    private fun withStream(test: ComposeUiTest.(Session) -> Unit) {
        val session = Session()
        DesktopSession(session::read).use { host ->
            val clip = runBlocking { host.reader.open() }
            runDesktopComposeUiTest(width = 390, height = 844) {
                setContent {
                    val scope = rememberCoroutineScope()
                    session.chat = remember { ChatState(host.reader, scope, clip.tracks.first(), null) { 0L } }
                    SampleTheme(ReaderThemeMode.LIGHT) {
                        CompositionLocalProvider(LocalAttachmentPicker provides session) {
                            if (session.visible) session.chat.Chat(0, clip.title, clip.duration, null, null) {}
                        }
                    }
                }
                onNodeWithTag("question").performTextInput("先读这一段")
                onNodeWithTag("send").performClick()
                try {
                    waitUntil(timeoutMillis = 15_000) { session.started.isCompleted }
                    test(session)
                } finally {
                    session.response.complete(Unit)
                    session.selected.complete(Unit)
                    waitUntil(timeoutMillis = 15_000) { !session.chat.busy }
                }
                assertTrue(host.replay.idle)
            }
        }
    }

    private fun ComposeUiTest.pickImage() {
        onNodeWithTag("chat_tools_button").performClick()
        onNodeWithTag("chat_attach_image_button").assertIsEnabled().performClick()
    }

    @Test fun attachmentsSelectedDuringAReplyRemainQueuedAfterStopAndOnlySendOnceWhenResumed() = withStream { session ->
        session.selected.complete(Unit)
        pickImage()
        onNodeWithTag("chat_composer_images").assertIsDisplayed()
        runOnIdle { session.visible = false }
        onNodeWithTag("reader_chat_panel").assertDoesNotExist()
        runOnIdle { session.visible = true }
        onNodeWithTag("chat_tools_button").performClick()
        waitUntil(timeoutMillis = 15_000) {
            onAllNodesWithTag("chat_attach_file_button").fetchSemanticsNodes().isNotEmpty()
        }
        onNodeWithTag("chat_attach_file_button").assertIsEnabled().performClick()
        waitUntil(timeoutMillis = 15_000) { session.chat.input.attachments.isNotEmpty() }
        onNodeWithText("笔记.md").assertIsDisplayed()
        onNodeWithTag("send").assertContentDescriptionEquals("排队").performClick()
        onNodeWithTag("chat_follow_ups").assertIsDisplayed()
        onNodeWithTag("question").performTextInput("保留新草稿")
        onNodeWithTag("stop").performClick()
        waitUntil(timeoutMillis = 15_000) { !session.chat.busy }
        assertTrue(session.chat.turns.single().stopped)
        assertTrue(session.chat.followUps().items.single().paused)
        onNodeWithText("继续发送").performClick()
        waitUntil(timeoutMillis = 15_000) { !session.chat.busy }
        onNodeWithTag("question").assertTextContains("保留新草稿")
        assertNull(session.chat.error)
        assertEquals(2, session.chat.turns.size)
        val last = session.chat.turns.last()
        assertEquals("图标.png", last.images.single().name)
        assertEquals("第一段📚\n第二段", last.attachments.single().text)
        assertFalse(last.stopped)
        assertFalse(session.chat.queue.hasItems)
    }

    private fun ComposeUiTest.queueAndPick(session: Session) {
        onNodeWithTag("question").performTextInput("第二问")
        onNodeWithTag("send").performClick()
        onNodeWithTag("question").performTextInput("第三问草稿")
        pickImage()
        runOnIdle { assertTrue(session.chat.selectingAttachments) }
        session.response.complete(Unit)
        waitUntil(timeoutMillis = 15_000) { !session.chat.busy }
        assertEquals(1, session.chat.turns.size)
    }

    @Test fun queuedQuestionWaitsForPickerAndNeverInheritsANewDraftImage() = withStream { session ->
        queueAndPick(session)
        session.selected.complete(Unit)
        waitUntil(timeoutMillis = 15_000) { session.chat.turns.size == 2 && !session.chat.busy }
        assertEquals("第二问", session.chat.turns.last().question)
        assertTrue(session.chat.turns.last().images.isEmpty())
        onNodeWithTag("question").assertTextContains("第三问草稿")
        onNodeWithTag("chat_composer_images").assertIsDisplayed()
    }

    @Test fun leavingDuringSelectionDoesNotSendAPendingQuestionOrAcceptALatePickerResult() = withStream { session ->
        queueAndPick(session)
        runOnIdle { session.visible = false }
        onNodeWithTag("reader_chat_panel").assertDoesNotExist()
        session.selected.complete(Unit)
        runOnIdle { session.visible = true }
        onNodeWithTag("question").assertTextContains("第三问草稿")
        onNodeWithTag("chat_composer_images").assertDoesNotExist()
        onNodeWithText("继续发送").assertIsDisplayed()
        assertEquals(1, session.chat.turns.size)
        assertFalse(session.chat.selectingAttachments)
        assertTrue(session.chat.followUps().items.single().paused)
    }
}
