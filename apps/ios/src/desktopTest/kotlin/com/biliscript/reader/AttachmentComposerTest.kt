package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.ChatAttachmentActions
import com.biliscript.mobile.chat.ChatImageAttachment
import com.biliscript.mobile.chat.ChatImageDecoder
import com.biliscript.mobile.chat.ChatModelSelector
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.mobile.chat.ChatTextAttachment
import com.biliscript.mobile.chat.MobileChat
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.chat.VideoChatContext
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import kotlin.io.encoding.Base64
import org.jetbrains.skia.Image
import org.junit.Assert.*
import org.junit.Test

private val image = File("sample/sample-15.webp").readBytes().let { bytes ->
    ChatImageAttachment("page", "原文.webp", "image/webp", "data:image/webp;base64,${Base64.encode(bytes)}", bytes.size.toLong())
}
private val note = ChatTextAttachment("note", "笔记.md", "text/markdown", 14L, "# AI\n双语。")
private val decode: ChatImageDecoder = { url, _ ->
    Image.makeFromEncoded(Base64.decode(url.substringAfter(','))).toComposeImageBitmap()
}

private class AttachmentPage {
    var conversation by mutableStateOf("first")
    var draft by mutableStateOf("")
    var quote by mutableStateOf<ChatQuoteAttachment?>(null)
    var busy by mutableStateOf(false)
    var turns by mutableStateOf(emptyList<MobileChatTurn>())
    var images by mutableStateOf(emptyList<ChatImageAttachment>())
    var files by mutableStateOf(emptyList<ChatTextAttachment>())
    var submitted: String? = null
    var edited: Pair<Int, String>? = null
    var retried: Int? = null
    var copied: Pair<String, String>? = null
    var models = false
    var context = ""

    @Composable
    fun Show(video: Boolean = false, allowImages: Boolean = true) {
        val actions = ChatAttachmentActions(
            images = images, attachments = files,
            onImagesChange = { images = it }, onAttachmentsChange = { files = it },
            onPickImages = if (allowImages) ({ images = listOf(image) }) else null,
            onPickFiles = { files = listOf(note) }, maxFiles = 1
        )
        val clip = if (video) VideoChatContext(
            5.0, "中文", "双语示例", onAsk = { context = it }, onJump = { error("时间不能触发跳转") },
            sampleLanguage = "zh"
        ) else null
        CompositionLocalProvider(LocalCopyText provides { { label, text -> copied = label to text; true } }) {
            MobileChat(
                turns = turns, busy = busy, draft = ChatComposerDraft(draft, quote, images, files), error = null, conversationKey = conversation,
                onDraft = {
                    draft = it.text
                    quote = it.quote
                },
                onSubmit = { submitted = it }, onEdit = { row, text -> edited = row to text },
                onStop = { busy = false }, onRetry = { retried = it },
                modifier = Modifier.testTag("attachment_page"), video = clip,
                composerAction = {
                    ChatModelSelector("reading-language-model-2026-12", busy, onClick = { models = true })
                },
                attachmentActions = actions, imageDecoder = decode
            )
        }
    }
}

@OptIn(ExperimentalTestApi::class)
class AttachmentComposerTest {
    private fun ComposeUiTest.capture(name: String) {
        val file = File("build/reports/chat-screenshots/$name.png")
        file.parentFile.mkdirs()
        val bitmap = onNodeWithTag("attachment_page").captureToImage().toAwtImage()
        ImageIO.write(bitmap, "png", file)
    }

    @Test fun selectingPreviewingAndRemovingAttachmentsAllowsAnEmptyQuestion() {
        runDesktopComposeUiTest(width = 390, height = 844) {
            val page = AttachmentPage()
            setContent { SampleTheme(ReaderThemeMode.LIGHT) { page.Show() } }
            onNodeWithTag("send").assertIsNotEnabled()
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_attach_image_button").performClick()
            waitUntil(timeoutMillis = 15000) {
                onAllNodesWithContentDescription(image.name).fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithContentDescription(image.name).performClick()
            onNodeWithTag("chat_image_preview_dialog").assertIsDisplayed()
            waitUntil(timeoutMillis = 15000) {
                onAllNodes(hasContentDescription(image.name) and hasAnyAncestor(hasTestTag("chat_image_preview_dialog")))
                    .fetchSemanticsNodes().isNotEmpty()
            }
            onNodeWithTag("chat_image_preview_close").performClick()
            onNodeWithTag("send").assertIsEnabled()
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithText("添加图片 (1/4)").assertIsDisplayed()
            onNodeWithTag("chat_attach_file_button").performClick()
            onNodeWithText(note.name).performClick()
            onNodeWithTag("chat_text_preview_dialog").assertIsDisplayed()
            onNodeWithText(note.text).assertIsDisplayed()
            onNodeWithText("复制文本").performClick()
            onNodeWithText("已复制").assertIsDisplayed()
            onNodeWithTag("chat_text_preview_close").performClick()
            capture("attachments-390-flyme-light")
            onNodeWithTag("chat_composer_image_remove_page").performClick()
            onNodeWithTag("chat_composer_images").assertDoesNotExist()
            onNodeWithTag("send").assertIsEnabled().performClick()
            onNodeWithTag("chat_composer_file_remove_note").performClick()
            onNodeWithTag("send").assertIsNotEnabled()
            runOnIdle {
                assertEquals(note.name to note.text, page.copied)
                assertEquals("", page.submitted)
                assertTrue(page.images.isEmpty() && page.files.isEmpty())
            }
        }
    }

    @Test fun editingToOnlyAttachmentsKeepsOtherDraftAndSwitchingConversationsClosesPreview() {
        runDesktopComposeUiTest(width = 600, height = 800) {
            val page = AttachmentPage().apply {
                turns = listOf(MobileChatTurn("概括", stopped = true, images = listOf(image), attachments = listOf(note)))
            }
            setContent { SampleTheme(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL) { page.Show() } }
            onNodeWithTag("question").performTextInput("下一轮")
            onNodeWithTag("chat_msg_file_note").performClick()
            onNodeWithText(note.text).assertIsDisplayed()
            onNodeWithTag("chat_text_preview_close").performClick()
            onNodeWithTag("chat_msg_user_menu_question-0").performTouchInput { longClick() }
            onNodeWithTag("chat_msg_edit_question-0").performClick()
            onNodeWithTag("chat_msg_edit_input_question-0").performTextClearance()
            onNodeWithTag("chat_msg_edit_submit_question-0").assertIsEnabled().performClick()
            onNodeWithTag("retry-0").performClick()
            onNodeWithTag("question").assertTextContains("下一轮")
            onNodeWithTag("chat_msg_image_page").performClick()
            onNodeWithTag("chat_image_preview_dialog").assertIsDisplayed()
            runOnIdle {
                assertEquals(0 to "", page.edited)
                assertEquals(0, page.retried)
                page.turns = emptyList()
                page.conversation = "second"
            }
            onNodeWithTag("chat_image_preview_dialog").assertDoesNotExist()
            onNodeWithTag("chat_msg_image_page").assertDoesNotExist()
        }
    }

    @Test fun narrowVideoOnlyOffersSupportedActionsAndPreservesTheDraftDuringContextLookup() {
        runDesktopComposeUiTest(width = 320, height = 640) {
            val page = AttachmentPage()
            setContent {
                SampleTheme(ReaderThemeMode.DARK, ReaderPalette.FLYME, 130) {
                    page.Show(video = true, allowImages = false)
                }
            }
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_attach_image_button").assertDoesNotExist()
            onNodeWithTag("chat_attach_file_button").performClick()
            onNodeWithTag("chat_model_selector").assertIsDisplayed().performClick()
            onNodeWithTag("context").assertIsDisplayed().performClick()
            onNodeWithTag("chat_composer_file_note").assertIsDisplayed()
            capture("attachments-320-flyme-dark")
            onNodeWithTag("chat_tools_button").performClick()
            onNodeWithTag("chat_attach_file_button").assertIsNotEnabled()
            onNodeWithTag("chat_compact_button").assertDoesNotExist()
            runOnIdle {
                assertTrue(page.models)
                assertEquals("查看 0:05 附近的字幕", page.context)
                assertNull(page.submitted)
                assertEquals(listOf(note), page.files)
            }
        }
    }
}
