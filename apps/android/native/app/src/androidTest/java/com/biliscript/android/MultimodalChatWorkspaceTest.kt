package com.biliscript.android

import com.biliscript.mobile.chat.ChatFrame
import com.biliscript.android.model.chatSearchSource
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.pressBack
import androidx.test.espresso.matcher.RootMatchers.isDialog
import androidx.test.espresso.matcher.ViewMatchers.isRoot
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatConversationRecord
import com.biliscript.android.model.ChatImageAttachment
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.mobile.chat.ChatQuoteAttachment
import com.biliscript.android.model.readerJson
import com.biliscript.android.model.SettingsOptions
import com.biliscript.android.model.ChatTextAttachment
import com.biliscript.mobile.chat.ChatToolStep
import com.biliscript.android.model.ConversationSummaryModel
import com.biliscript.android.model.OverviewAnalysisModel
import com.biliscript.android.model.ProviderItem
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderSnapshotModel
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.model.SubtitleCue
import com.biliscript.android.model.ThinkingEntry
import com.biliscript.android.model.ThinkingView
import com.biliscript.android.model.VideoClip
import com.biliscript.mobile.chat.stripMarkdownToPlainText
import com.biliscript.android.ui.chat.ChatComposerDraft
import com.biliscript.android.ui.chat.ChatHistorySubpage
import com.biliscript.android.ui.chat.ConversationResults
import com.biliscript.android.ui.chat.ChatModelChoice
import com.biliscript.android.ui.chat.ChatModelPicker
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.android.ui.chat.ChatSpeechEngine
import com.biliscript.mobile.chat.GenerationStream
import com.biliscript.android.ui.chat.ImageWebpCompressor
import com.biliscript.android.ui.chat.TextAttachmentLoader
import com.biliscript.mobile.chat.speechTextFromMarkdown
import com.biliscript.android.ui.chat.splitSpeechText
import com.biliscript.mobile.reader.OverviewPanel
import com.biliscript.mobile.reader.READER_TAB_CHAT
import com.biliscript.android.ui.reader.ReaderWorkspaceContent
import com.biliscript.mobile.reader.SubtitleQuoteDraft
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

private class FakeChatSpeechEngine : ChatSpeechEngine {
    val spoken = mutableListOf<List<String>>()
    var stopped = 0
    var released = 0
    var pendingDone: (() -> Unit)? = null
    var pendingError: (() -> Unit)? = null

    override fun speak(chunks: List<String>, onDone: () -> Unit, onError: () -> Unit) {
        spoken.add(chunks)
        pendingDone = onDone
        pendingError = onError
    }

    override fun stop() {
        stopped += 1
        pendingDone = null
        pendingError = null
    }

    override fun release() {
        released += 1
    }

    fun finish() {
        val done = pendingDone
        pendingDone = null
        pendingError = null
        done?.invoke()
    }

    fun fail() {
        val error = pendingError
        pendingDone = null
        pendingError = null
        error?.invoke()
    }
}

@RunWith(AndroidJUnit4::class)
class MultimodalChatWorkspaceTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    private fun createTinyWebpAttachment(id: String = "img-1", name: String = "slide.webp"): ChatImageAttachment {
        val bmp = Bitmap.createBitmap(48, 32, Bitmap.Config.ARGB_8888)
        Canvas(bmp).drawColor(Color.rgb(42, 128, 210))
        return try {
            ImageWebpCompressor.compressBitmap(bmp, name = name).getOrThrow().copy(id = id)
        } finally {
            bmp.recycle()
        }
    }

    @Test
    fun chatModelsJsonRoundTripAndToolTurnProjectionPreserveAllFields() {
        val image = createTinyWebpAttachment("img-rt", "frame.webp")
        val textFile = ChatTextAttachment(
            id = "txt-rt",
            name = "notes.md",
            mime = "text/markdown",
            sizeBytes = 24L,
            text = "# 提纲\n- 要点一"
        )
        val quote = ChatQuoteAttachment(
            text = "这是一段关键字幕",
            secondaryText = "This is a key cue",
            startSec = 12.0,
            endSec = 18.0,
            sourceLabel = "引用字幕 · 00:12 - 00:18"
        )
        val userMsg = ChatMessageRecord(
            id = "u1",
            role = "user",
            content = "${quote.toPromptPrefix()}请深入解析这段内容",
            userInput = "请深入解析这段内容",
            images = listOf(image),
            attachments = listOf(textFile),
            quote = quote
        )
        val toolCallAssistant = ChatMessageRecord(
            id = "a_tool",
            role = "assistant",
            content = "",
            thinking = "先联网核实一下发布时间。",
            rawExtraJson = JSONObject().put(
                "tool_calls",
                JSONArray().put(
                    JSONObject()
                        .put("id", "call_search_1")
                        .put("type", "function")
                        .put(
                            "function",
                            JSONObject()
                                .put("name", "web_search")
                                .put("arguments", """{"query":"Compose 2026 release"}""")
                        )
                )
            )
        )
        val toolResult = ChatMessageRecord(
            id = "t_1",
            role = "tool",
            content = JSONArray().put(
                JSONObject()
                    .put("title", "Jetpack Compose Notes")
                    .put("url", "https://developer.android.com/compose")
                    .put("snippet", "Official Compose release summary")
                    .put("paid", false)
            ).toString(),
            rawExtraJson = JSONObject().put("tool_call_id", "call_search_1")
        )
        val assistantMsg = ChatMessageRecord(
            id = "a1",
            role = "assistant",
            content = "## 核心结论\n\n请参考 [官方文档](https://developer.android.com/compose) 与 **01:20**。",
            thinking = "综合检索结果整理结论。",
            questions = listOf("发布了哪些功能？"),
            stopped = false
        )
        val conv = ChatConversationRecord(
            id = "conv-roundtrip",
            title = "深度拆解测试",
            contextKey = "bilibili|BV1rt|101",
            contextTitle = "测试视频",
            contextUrl = "https://www.bilibili.com/video/BV1rt",
            createdAt = 1700000000000L,
            updatedAt = 1700000005000L,
            messages = listOf(userMsg, toolCallAssistant, toolResult, assistantMsg)
        )

        val serialized = conv.toJson()
        serialized.put("transcriptMode", "native")
        // Wire format for ImagePart uses raw base64 in `data` (no `data:...;base64,` prefix)
        val wireImage = serialized.getJSONArray("messages").getJSONObject(0)
            .getJSONArray("images").getJSONObject(0)
        assertEquals("image/webp", wireImage.getString("mime"))
        assertFalse(wireImage.getString("data").startsWith("data:"))

        val restored = ChatConversationRecord.fromJson(serialized)
        val truncated = restored.copy(messages = restored.messages.take(1)).toJson()
        assertEquals("native", truncated.getString("transcriptMode"))
        assertEquals(1, truncated.getJSONArray("messages").length())
        assertEquals(conv.id, restored.id)
        assertEquals(conv.title, restored.title)
        assertEquals(4, restored.messages.size)
        val restoredUser = restored.messages[0]
        assertEquals(image.dataUrl, restoredUser.images.single().dataUrl)
        assertEquals(textFile.text, restoredUser.attachments.single().text)
        assertEquals(12.0, restoredUser.quote?.startSec)

        // Projection folds tool_calls + tool result into assistantMsg.toolSteps with sources
        val displayed = ChatMessageRecord.buildDisplayMessages(restored.messages)
        assertEquals(2, displayed.size)
        val displayedAssistant = displayed[1]
        assertEquals("a1", displayedAssistant.id)
        assertEquals(listOf("发布了哪些功能？"), displayedAssistant.questions)
        assertTrue(displayedAssistant.thinking.orEmpty().contains("先联网核实"))
        assertTrue(displayedAssistant.thinking.orEmpty().contains("综合检索结果"))
        assertEquals(1, displayedAssistant.toolSteps.size)
        assertEquals("Compose 2026 release", displayedAssistant.toolSteps[0].query)
        assertEquals("Jetpack Compose Notes", displayedAssistant.toolSteps[0].sources.single().title)
        assertEquals("developer.android.com", displayedAssistant.toolSteps[0].sources.single().displayDomain)

        val plain = stripMarkdownToPlainText("<think>隐藏</think>\n## 标题\n**加粗** 与 [链接](https://example.com) `code`")
        assertFalse(plain.contains("隐藏"))
        assertFalse(plain.contains("##"))
        assertFalse(plain.contains("**"))
        assertTrue(plain.contains("标题"))
        assertTrue(plain.contains("加粗"))
        assertTrue(plain.contains("链接"))
    }

    @Test
    fun imageWebpCompressorDownscalesOversizedBitmapAndEnforcesLimits() {
        val large = Bitmap.createBitmap(2400, 1600, Bitmap.Config.ARGB_8888)
        Canvas(large).drawColor(Color.rgb(30, 80, 140))
        try {
            val result = ImageWebpCompressor.compressBitmap(large, name = "photo.jpg")
            assertTrue(result.isSuccess)
            val attachment = result.getOrThrow()
            assertEquals("image/webp", attachment.mime)
            assertTrue(attachment.dataUrl.startsWith("data:image/webp;base64,"))
            assertTrue(attachment.sizeBytes <= ImageWebpCompressor.IMAGE_MAX_BYTES)
            assertEquals("photo.webp", attachment.name)

            val decoded = ImageWebpCompressor.decodeDataUrlToBitmap(attachment.dataUrl, maxEdgePx = 2000)
            assertNotNull(decoded)
            assertEquals(1568, decoded!!.width)
            assertEquals(1045, decoded.height)
            decoded.recycle()

            // Enforce max 4 count
            val tooMany = ImageWebpCompressor.compressBitmap(
                large,
                name = "fifth.png",
                existingCount = ImageWebpCompressor.IMAGE_MAX_COUNT
            )
            assertTrue(tooMany.isFailure)

            // Enforce 4MB total payload
            val overTotal = ImageWebpCompressor.compressBitmap(
                large,
                name = "over.png",
                existingCount = 1,
                existingTotalBytes = ImageWebpCompressor.IMAGE_MAX_TOTAL_BYTES.toLong()
            )
            assertTrue(overTotal.isFailure)
        } finally {
            large.recycle()
        }
    }

    @Test
    fun textAttachmentLoaderValidatesEncodingMimeAndLimits() = runBlocking {
        val host = (context.applicationContext as ReaderApplication).reader
        val limits = readerJson.decodeFromString<SettingsOptions>(
            host.dispatch("getSettingsOptions", JSONArray())
        ).textAttachments!!
        val loader = TextAttachmentLoader(host, limits)
        val bomBytes = "\uFEFF第一行\r\n第二行".toByteArray()
        val item = loader.validateAndBuildTextAttachment("script.srt", bomBytes)
        assertEquals("script.srt", item.name)
        assertEquals("第一行\n第二行", item.text)
        assertEquals(bomBytes.size.toLong(), item.sizeBytes)

        val kotlin = loader.validateAndBuildTextAttachment("script.kts", "println(1)".toByteArray())
        assertEquals("text/x-kotlin", kotlin.mime)
        val plain = loader.validateAndBuildTextAttachment("README", "hello".toByteArray())
        assertEquals("hello", plain.text)

        suspend fun rejection(name: String, bytes: ByteArray, count: Int = 0) =
            runCatching { loader.validateAndBuildTextAttachment(name, bytes, existingCount = count) }
                .exceptionOrNull()?.message.orEmpty()

        assertTrue(rejection("archive.zip", "hello".toByteArray()).contains("二进制"))
        assertTrue(rejection("notes.txt", byteArrayOf(0x41, 0, 0x42)).contains("二进制"))
        assertTrue(rejection("notes.txt", byteArrayOf(0xC3.toByte(), 0x28)).contains("UTF-8"))
        assertTrue(rejection("notes.txt", "%PDF-1.4".toByteArray()).contains("PDF"))
        assertTrue(rejection("huge.md", ByteArray(limits.maxBytes + 1)).contains("超过"))
        assertTrue(rejection("fifth.json", "{}".toByteArray(), limits.maxCount).contains("最多"))
    }

    @Test
    fun chatPanelStreamingThoughtChainSourcesWidgetsAndActionsWorkEndToEnd() {
        val jumpedTimes = mutableListOf<Double>()
        val openedUrls = mutableListOf<String>()
        val editedCalls = mutableListOf<Pair<String, String>>()
        val regeneratedIds = mutableListOf<String>()
        var draftState by mutableStateOf(ChatComposerDraft())

        val image = createTinyWebpAttachment("img-ui-1", "diagram.webp")
        val textFile = ChatTextAttachment(
            id = "txt-ui-1",
            name = "outline.md",
            mime = "text/markdown",
            sizeBytes = 64L,
            text = "# Outline\nSection 1"
        )
        val userMsg = ChatMessageRecord(
            id = "u-1",
            role = "user",
            content = "请总结这个视频的要点",
            userInput = "请总结这个视频的要点",
            images = listOf(image),
            attachments = listOf(textFile)
        )
        val assistantMd = buildString {
            appendLine("## 核心总结")
            appendLine("请重点看 01:15 的架构演进与状态流设计。")
            appendLine()
            appendLine("```biliscript-clips")
            appendLine("""{"title":"精选片段","clips":[{"id":"c1","title":"架构总览","summary":"核心分层讲解","from":75,"to":120}]}""")
            appendLine("```")
            appendLine()
            appendLine("```biliscript-quiz")
            appendLine("""{"title":"随堂测验","questions":[{"id":"q1","type":"single","question":"主控线程职责是什么？","options":["渲染 UI","直接阻塞 I/O"],"answer":[0],"explanation":"保持主线程流畅"}]}""")
            appendLine("```")
            appendLine()
            appendLine("```biliscript-cards")
            appendLine("""{"title":"复习词卡","deck":"Android","cards":[{"id":"k1","front":"IME 同步","back":"使用 WindowInsetsAnimation 逐帧跟随"}]}""")
            appendLine("```")
        }
        val assistantMsg = ChatMessageRecord(
            id = "a-1",
            role = "assistant",
            content = assistantMd,
            thinking = "先核对视频字幕与外部官方文档，再组织卡片输出。",
            toolSteps = listOf(
                ChatToolStep(
                    id = "s-1",
                    name = "web_search",
                    query = "Android IME WindowInsetsAnimation",
                    status = "done",
                    sources = listOf(
                        chatSearchSource(
                            title = "Android IME Animation Guide",
                            url = "https://developer.android.com/develop/ui/views/layout/sw-keyboard",
                            snippet = "Synchronize keyboard animations with app content"
                        )
                    )
                )
            )
        )

        val task = ActiveTaskItem(
            requestId = "chat-live",
            kind = "chat",
            progress = "正在生成内容",
            partialText = "流式补充结论...",
            partialThinking = "正在核验最新细节..."
        )
        lateinit var stream: GenerationStream
        composeRule.setContent {
            val scope = rememberCoroutineScope()
            stream = remember(scope) { GenerationStream(scope).apply { replace(task) } }
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 410.dp, height = 780.dp)) {
                    ChatPanel(
                        input = ChatPanelInput(
                            messages = listOf(userMsg, assistantMsg),
                            videoTitle = "Android 架构实战",
                            activeChatTask = task,
                            chatStream = stream.state,
                            draft = draftState,
                            onDraftChange = { draftState = it },
                            onEditAndResend = { target, next -> editedCalls += target.id to next },
                            onRegenerate = { target -> regeneratedIds += target.id },
                            onJumpToTime = { sec -> jumpedTimes += sec },
                            onOpenUrl = { url -> openedUrls += url }
                        )
                    )
                }
            }
        }

        // Streaming card rendered
        composeRule.onNodeWithTag("reader_chat_streaming").assertIsDisplayed()
        composeRule.onNodeWithText("流式补充结论...", substring = true).assertIsDisplayed()

        val delta = ChatFrame(task.requestId, "conversation", "token", "重试结果")
        val firstSource = chatSearchSource("GitHub Docs", "https://docs.github.com/")
        val search = delta.copy(eventType = "tool-result", toolId = "search", toolSources = listOf(firstSource))
        composeRule.runOnUiThread { stream.acceptChat(search) { _, _ -> "" } }
        composeRule.onNode(hasTestTag("chat_search_sources_toggle") and hasAnyAncestor(hasTestTag("reader_chat_streaming")))
            .performScrollTo().performClick()
        composeRule.onNodeWithText("GitHub Docs").assertIsDisplayed()
        val nextSource = chatSearchSource("浏览器文档", "https://developer.mozilla.org/")
        composeRule.runOnUiThread {
            stream.acceptChat(search.copy(toolId = "more", toolSources = listOf(firstSource.copy(paid = true), nextSource))) { _, _ -> "" }
        }
        composeRule.onNodeWithText("付费").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_search_source_item_2").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_search_source_item_1").performClick()
        assertEquals(listOf(nextSource.url), openedUrls)

        composeRule.runOnUiThread {
            stream.replace(task)
            stream.acceptChat(delta) { _, _ -> "" }
            stream.acceptChat(delta.copy(data = "过期文本")) { _, _ -> "" }
            stream.acceptChat(delta.copy(eventType = "stream-reset")) { _, _ -> "" }
        }
        composeRule.onNodeWithText("流式补充结论...", substring = true).assertDoesNotExist()
        composeRule.runOnUiThread {
            stream.acceptChat(delta) { _, _ -> "" }
            stream.acceptChat(delta.copy(data = "已更新")) { _, _ -> "" }
            assertEquals("重试结果", stream.state.value?.partialText)
            stream.flush()
        }
        composeRule.onNodeWithText("重试结果已更新").assertIsDisplayed()

        // Scroll to top to inspect user message, attachments & previews
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToIndex(0)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_msg_image_img-ui-1").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("chat_image_preview_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_image_preview_close").performClick()
        composeRule.onNodeWithTag("chat_image_preview_dialog").assertDoesNotExist()

        composeRule.onNodeWithTag("chat_msg_file_txt-ui-1").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("chat_text_preview_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_text_preview_close").performClick()
        composeRule.onNodeWithTag("chat_text_preview_dialog").assertDoesNotExist()

        // Assistant message: thought chain + search sources + native widgets + copy + partial selection
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToIndex(1)
        composeRule.waitForIdle()
        composeRule.onAllNodesWithTag("chat_thought_chain_toggle")[0].assertHeightIsAtLeast(44.dp).performClick()
        composeRule.onNodeWithText("先核对视频字幕", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("chat_search_sources_toggle").performScrollTo().assertHeightIsAtLeast(44.dp).performClick()
        composeRule.onNodeWithTag("chat_search_source_item_0").assertIsDisplayed().performClick()
        assertEquals(listOf(nextSource.url, "https://developer.android.com/develop/ui/views/layout/sw-keyboard"), openedUrls)

        // Embedded native widgets rendered inside MarkdownView
        composeRule.onNodeWithText("精选片段", substring = true).performScrollTo().assertIsDisplayed()

        // Scroll deterministically within the tall assistant card so lower widgets & action bar are cleanly visible
        composeRule.onNodeWithText("随堂测验", substring = true).performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("复习词卡", substring = true).performScrollTo().assertIsDisplayed()

        // Scroll to the streaming footer so isNearBottom=true hides the floating jump-to-bottom pill
        // and leaves the assistant action bar cleanly unobstructed in the viewport
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToIndex(2)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_msg_actions_a-1").performScrollTo()
        composeRule.waitForIdle()

        // Copy Markdown / Plain text
        composeRule.onNodeWithTag("chat_msg_copy_a-1").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_msg_copy_plain").performClick()
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val copiedText = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
        assertTrue(copiedText.contains("核心总结"))
        assertFalse(copiedText.contains("## "))

        composeRule.onNodeWithTag("chat_msg_partial_select_a-1").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_msg_body_a-1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_copy_a-1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_select_a-1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_regenerate_a-1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_read_a-1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_select_a-1").performClick()
        composeRule.onNodeWithTag("chat_selection_toolbar").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_copy").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_select_all").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_quote").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_read").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_select_all").performClick()
        composeRule.onNodeWithTag("chat_selection_toolbar").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_quote").performClick()
        composeRule.waitForIdle()
        assertNotNull(draftState.quote)
        assertTrue(draftState.quote!!.text.contains("核心总结"))
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
    }

    @Test
    fun liveReplyKeepsManualExpansionAndCitationNumbersThroughCompletion() {
        val first = chatSearchSource("第一篇", "https://example.com/one")
        val second = chatSearchSource("第二篇", "https://example.com/two")
        val steps = listOf(
            ChatToolStep("one", "web_search", sources = listOf(first)),
            ChatToolStep("two", "web_search", sources = listOf(first, second))
        )
        val answer = "回看 01:15 的演示。\n\n对照资料 [3] 和 [9]。"
        val task = ActiveTaskItem(
            "turn", "chat", partialText = answer, partialThinking = "核对时间",
            partialToolSteps = steps, progress = "正在生成内容"
        )
        val message = ChatMessageRecord(
            id = assistantMessageId(task.requestId), role = "assistant", content = answer,
            thinking = task.partialThinking, toolSteps = steps
        )
        val jumps = mutableListOf<Double>()
        val opened = mutableListOf<String>()
        var input by mutableStateOf(
            ChatPanelInput(
                messages = emptyList(), activeChatTask = task,
                onJumpToTime = { jumps.add(it) }, onOpenUrl = { opened.add(it) }
            )
        )
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatPanel(input)
            }
        }
        composeRule.onAllNodesWithContentDescription("停止生成").assertCountEquals(1)
        composeRule.onNodeWithText("回看 01:15 的演示。").performFirstLinkClick()
        assertEquals(listOf(75.0), jumps)
        composeRule.onNodeWithTag("chat_thought_chain_toggle").performClick()
        composeRule.runOnIdle { input = input.copy(messages = listOf(message), activeChatTask = null) }
        composeRule.onNodeWithText("核对时间").assertIsDisplayed()
        composeRule.onNodeWithText("对照资料 [3] 和 [9]。").performFirstLinkClick()
        assertEquals(listOf(second.url), opened)
    }

    @Test
    fun enterPreferenceControlsDraftAndEditedMessage() {
        var sendOnEnter by mutableStateOf(false)
        var draft by mutableStateOf(ChatComposerDraft())
        val sent = mutableListOf<String>()
        val message = ChatMessageRecord(id = "question", role = "user", content = "原文", userInput = "原文")
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                ChatPanel(input = ChatPanelInput(
                    messages = listOf(message),
                    sendOnEnter = sendOnEnter,
                    draft = draft,
                    onDraftChange = { draft = it },
                    onSendMessage = {
                        sent.add(draft.text)
                        draft = ChatComposerDraft()
                    },
                    onEditAndResend = { _, text -> sent.add(text) }
                ))
            }
        }

        val input = composeRule.onNodeWithTag("reader_chat_input")
        input.performTextInput("首行")
        input.performKeyInput { pressKey(Key.Enter) }
        input.performTextInput("次行")
        composeRule.runOnIdle {
            assertEquals("首行\n次行", draft.text)
            assertTrue(sent.isEmpty())
        }
        composeRule.onNodeWithTag("reader_chat_send").performClick()
        composeRule.runOnIdle { sendOnEnter = true }
        input.performTextInput("软键盘")
        input.performImeAction()
        input.performTextInput("实体键盘")
        input.performKeyInput { pressKey(Key.Enter) }
        val actions = input.fetchSemanticsNode().config
        composeRule.runOnIdle {
            assertTrue(checkNotNull(actions[SemanticsActions.InsertTextAtCursor].action)(AnnotatedString("同帧发送")))
            assertTrue(checkNotNull(actions[SemanticsActions.OnImeAction].action)())
        }
        composeRule.runOnIdle { assertEquals("", draft.text) }
        composeRule.onNodeWithTag("chat_msg_user_menu_question").performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_edit_question").performClick()
        val edit = composeRule.onNodeWithTag("chat_msg_edit_input_question")
        edit.performTextClearance()
        edit.performTextInput("重发")
        edit.performImeAction()
        composeRule.runOnIdle { assertEquals(listOf("首行\n次行", "软键盘", "实体键盘", "同帧发送", "重发"), sent) }
    }

    @Test
    fun editResendRegenerateQuestionsModelThinkingAndCostGuardWork() {
        var editedResult: Pair<String, String>? = null
        var regeneratedId: String? = null
        var costConfirmedCount = 0
        var thinkingLevel: String? = null
        var costGuardMsg by mutableStateOf<String?>("费用确认：预计消耗 20,000 tokens，是否继续？")
        var draft by mutableStateOf(ChatComposerDraft())

        var asked: String? = null
        val longName = "DeepSeek-Experimental-Long-Context-Preview-v4.1-flash"
        val models = listOf(
            ChatModelChoice(ProviderItem("openai", "OpenAI", "https://api.openai.com/v1"), "gpt-4.1"),
            ChatModelChoice(ProviderItem("ms", "ModelScope", "https://example.org", modelLabels = mapOf("deepseek-ai/$longName" to longName)), "deepseek-ai/$longName")
        )
        val messages = listOf(
            ChatMessageRecord(id = "u-edit", role = "user", content = "原始提问", userInput = "原始提问"),
            ChatMessageRecord(id = "a-regen", role = "assistant", content = "初始回答内容", questions = listOf("如何应用？"))
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 410.dp, height = 780.dp)) {
                    ChatPanel(
                        input = ChatPanelInput(
                            messages = messages,
                            draft = draft,
                            onDraftChange = { draft = it },
                            onSendQuickPrompt = { asked = it },
                            modelPicker = ChatModelPicker(
                                models, models.first { it.providerId == (draft.overrideProviderId ?: "openai") },
                                ThinkingView("默认", listOf(ThinkingEntry("high", "开启", false, true)), null),
                                overridesThinking = false
                            ),
                            onThinkingLevelChange = { thinkingLevel = it },
                            costGuardMessage = costGuardMsg,
                            onEditAndResend = { msg, text -> editedResult = msg.id to text },
                            onRegenerate = { msg -> regeneratedId = msg.id },
                            onConfirmCostGuard = {
                                costConfirmedCount += 1
                                costGuardMsg = null
                            },
                            onDismissCostGuard = { costGuardMsg = null }
                        )
                    )
                }
            }
        }

        // Cost guard confirmation dialog
        composeRule.onNodeWithTag("chat_cost_guard_dialog").assertIsDisplayed()
        composeRule.onNodeWithText("确认继续").performClick()
        composeRule.waitForIdle()
        assertEquals(1, costConfirmedCount)

        // Edit user message in-place & save and resend
        composeRule.onNodeWithTag("chat_msg_user_menu_u-edit").performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_edit_u-edit").performClick()
        composeRule.onNodeWithTag("chat_msg_edit_input_u-edit").performTextClearance()
        composeRule.onNodeWithTag("chat_msg_edit_input_u-edit").performTextInput("修改后的提问")
        composeRule.onNodeWithTag("chat_msg_edit_submit_u-edit").performClick()
        composeRule.waitForIdle()
        assertEquals("u-edit" to "修改后的提问", editedResult)

        // Regenerate assistant message
        composeRule.onNodeWithTag("chat_msg_regenerate_a-regen").performClick()
        composeRule.waitForIdle()
        assertEquals("a-regen", regeneratedId)

        composeRule.onNodeWithText("如何应用？").performClick()
        composeRule.runOnIdle { assertEquals("如何应用？", asked) }
        composeRule.onNodeWithTag("reader_chat_input").performTextInput("/summary")
        composeRule.onNodeWithText("如何应用？").assertDoesNotExist()
        composeRule.runOnIdle { assertEquals("/summary", draft.text) }

        // Unified inline Model & Thinking selector inside composer card
        composeRule.onNodeWithTag("chat_model_selector").performClick()
        composeRule.onNodeWithText(longName).performClick()
        composeRule.waitForIdle()
        assertEquals("ms", draft.overrideProviderId)
        assertEquals("deepseek-ai/$longName", draft.overrideModel)
        val layouts = mutableListOf<TextLayoutResult>()
        composeRule.onNodeWithText(longName, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val label = layouts.single()
        assertTrue(label.isLineEllipsized(0))
        assertTrue(label.getBoundingBox(longName.lastIndex).width > 0f)

        composeRule.onNodeWithTag("chat_model_selector").performClick()
        composeRule.onNodeWithTag("chat_thinking_option_high").assertTextContains("开启").performClick()
        composeRule.runOnIdle { assertEquals("high", thinkingLevel) }

        composeRule.onNodeWithTag("chat_tools_button").performClick()
        composeRule.onNodeWithTag("chat_attach_image_button").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_attach_file_button").assertIsDisplayed()
    }

    @Test
    fun chatLongPressMenusSelectionToolbarReadAndDisabledItemsWork() {
        val engine = FakeChatSpeechEngine()
        var draft by mutableStateOf(ChatComposerDraft())
        var fullSheetCount = 0
        var regeneratedId: String? = null
        val messages = listOf(
            ChatMessageRecord(id = "u1", role = "user", content = "请总结要点", userInput = "请总结要点"),
            ChatMessageRecord(
                id = "a1",
                role = "assistant",
                content = "## 核心总结\n\n请重点看 **01:15** 的架构演进。\n\n```kotlin\nval answer = 42\n```"
            ),
            ChatMessageRecord(id = "u2", role = "user", content = "", userInput = "")
        )

        val haptics = composeRule.setContentRecordingHaptics {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 410.dp, height = 780.dp)) {
                    ChatPanel(
                        input = ChatPanelInput(
                            messages = messages,
                            draft = draft,
                            onDraftChange = { draft = it },
                            onRequestFullSheet = { fullSheetCount += 1 },
                            onRegenerate = { regeneratedId = it.id }
                        ),
                        speechEngineFactory = { engine }
                    )
                }
            }
        }

        // Single click does not open the input menu; long press does.
        composeRule.onNodeWithTag("chat_msg_user_menu_u1").performClick()
        composeRule.onNodeWithTag("chat_user_copy_u1").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_msg_user_menu_u1").performTouchInput { longClick() }
        composeRule.runOnIdle { assertEquals(1, haptics.count { it == HapticFeedbackType.LongPress }) }
        composeRule.onNodeWithTag("chat_user_copy_u1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_user_select_u1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_edit_u1").assertIsDisplayed()
        composeRule.onNodeWithText("分享").assertDoesNotExist()

        composeRule.onNodeWithTag("chat_user_select_u1").performClick()
        composeRule.onNodeWithTag("chat_user_selection_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_user_selection_field").assertIsDisplayed()
        onView(isRoot()).inRoot(isDialog()).perform(pressBack())
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_user_selection_dialog").assertDoesNotExist()

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo()
        composeRule.onNodeWithTag("chat_msg_partial_select_a1").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_msg_read_a1").performScrollTo().assertIsDisplayed()

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_copy_a1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_select_a1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_regenerate_a1").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_read_a1").assertIsDisplayed()

        composeRule.onNodeWithTag("chat_msg_menu_copy_a1").performClick()
        composeRule.waitForIdle()
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val copied = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
        assertTrue(copied.contains("核心总结"))
        assertFalse(copied.contains("##"))

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_select_a1").performClick()
        composeRule.onNodeWithTag("chat_selection_toolbar").assertIsDisplayed()
        val copyLeft = composeRule.onNodeWithTag("chat_selection_copy").assertIsDisplayed().fetchSemanticsNode().boundsInWindow.left
        val selectAllLeft = composeRule.onNodeWithTag("chat_selection_select_all").assertIsDisplayed().fetchSemanticsNode().boundsInWindow.left
        val quoteLeft = composeRule.onNodeWithTag("chat_selection_quote").assertIsDisplayed().fetchSemanticsNode().boundsInWindow.left
        val readLeft = composeRule.onNodeWithTag("chat_selection_read").assertIsDisplayed().fetchSemanticsNode().boundsInWindow.left
        assertTrue(copyLeft < selectAllLeft && selectAllLeft < quoteLeft && quoteLeft < readLeft)
        composeRule.onNodeWithTag("chat_selection_select_all").performClick()
        composeRule.onNodeWithTag("chat_selection_toolbar").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_selection_read").performClick()
        composeRule.waitForIdle()
        assertTrue(engine.spoken.isNotEmpty())
        assertTrue(engine.spoken.last().joinToString("").contains("核心总结"))
        composeRule.onNodeWithTag("chat_selection_toolbar").assertDoesNotExist()
        composeRule.onNodeWithContentDescription("停止朗读").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_read_a1").performClick()
        composeRule.waitForIdle()
        assertNull(engine.pendingDone)
        composeRule.onNodeWithContentDescription("朗读回答").assertIsDisplayed()

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_read_a1").performClick()
        composeRule.waitForIdle()
        val spokenWhole = engine.spoken.last().joinToString("")
        assertTrue(spokenWhole.contains("代码块，已跳过"))
        assertFalse(spokenWhole.contains("val answer"))
        assertFalse(spokenWhole.contains("01:15"))
        composeRule.onNodeWithContentDescription("停止朗读").assertIsDisplayed()

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_regenerate_a1").performClick()
        composeRule.waitForIdle()
        assertEquals("a1", regeneratedId)
        composeRule.onNodeWithContentDescription("朗读回答").assertIsDisplayed()

        composeRule.onNodeWithTag("chat_msg_body_a1").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_msg_menu_select_a1").performClick()
        composeRule.onNodeWithTag("chat_selection_quote").performClick()
        composeRule.waitForIdle()
        assertNotNull(draft.quote)
        assertEquals("assistant", draft.quote?.sourceRole)
        assertTrue(draft.quote!!.text.contains("架构演进"))
        assertFalse(draft.quote!!.text.contains("核心总结"))
        assertFalse(draft.quote!!.text.contains("val answer"))
        assertEquals(1, fullSheetCount)

        composeRule.onNodeWithTag("chat_msg_user_menu_u2").performScrollTo().performTouchInput { longClick() }
        composeRule.onNodeWithTag("chat_user_copy_u2").assertIsNotEnabled()
        composeRule.onNodeWithTag("chat_user_select_u2").assertIsNotEnabled()
        composeRule.onNodeWithTag("chat_msg_edit_u2").assertIsEnabled()
    }

    @Test
    fun chatSpeechTextAndControllerBehaveDeterministically() {
        val text = speechTextFromMarkdown(
            "## 标题\n\n请参考 [官方文档](https://example.com) 与 **01:15** [3]。\n\n```kotlin\nval x = 1\n```\n\n尾段。"
        )
        assertTrue(text.contains("标题"))
        assertTrue(text.contains("官方文档"))
        assertTrue(text.contains("代码块，已跳过"))
        assertFalse(text.contains("##"))
        assertFalse(text.contains("01:15"))
        assertFalse(text.contains("[3]"))
        assertFalse(text.contains("val x"))

        val chunks = splitSpeechText("第一句。".repeat(200), maxChunkChars = 100)
        assertTrue(chunks.size > 1)
        assertTrue(chunks.all { it.length <= 100 })

        val engine = FakeChatSpeechEngine()
        val speech = ChatSpeech(engine)
        speech.toggle("a1", "第一段。")
        assertEquals("a1", speech.activeMessageId)
        assertEquals(1, engine.spoken.size)
        engine.finish()
        assertNull(speech.activeMessageId)

        speech.toggle("a1", "第一段。")
        assertEquals("a1", speech.activeMessageId)
        speech.toggle("a1", "第一段。")
        assertNull(speech.activeMessageId)
        assertTrue(engine.stopped > 0)

        speech.speak("a2", "第二条")
        speech.speak("a3", "第三条")
        assertEquals("a3", speech.activeMessageId)
        assertTrue(engine.stopped > 0)
        engine.fail()
        assertNull(speech.activeMessageId)
        assertEquals("当前设备无法朗读", speech.errorMessage)
        speech.clearError()
        assertNull(speech.errorMessage)

        speech.speak("a4", "   ")
        assertNull(speech.activeMessageId)
        assertEquals("当前设备无法朗读", speech.errorMessage)
        speech.release()
        assertEquals(1, engine.released)
    }

    @Test
    fun smartScrollRevealsJumpToBottomButtonAndMultiSessionHistoryManagesThreads() {
        val longMessages = (0 until 18).flatMap { turn ->
            listOf(
                ChatMessageRecord(id = "u_$turn", role = "user", content = "第 $turn 轮提问：请展开讲解架构细节。"),
                ChatMessageRecord(
                    id = "a_$turn",
                    role = "assistant",
                    content = "第 $turn 轮回答：\n\n这是一段用于验证智能滚底与手动上滑脱离自动跟随的多行 Markdown 内容，涵盖状态流、渲染管线与内存隔离策略。"
                )
            )
        }

        var showHistory by mutableStateOf(false)
        var conversations by mutableStateOf(
            listOf(
                ConversationSummaryModel("c1", "第一次对话", 1700000100000L, 4),
                ConversationSummaryModel("c2", "第二次对话", 1700000200000L, 2)
            )
        )
        var activeConvId by mutableStateOf("c1")
        var newConvCount = 0
        var regenerateId: String? = null

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.size(width = 400.dp, height = 640.dp)) {
                    if (showHistory) {
                        ChatHistorySubpage(
                            results = ConversationResults(conversations, false, "当前视频暂无历史对话。"),
                            query = "",
                            onQueryChange = {},
                            activeConversationId = activeConvId,
                            onSelectConversation = { item ->
                                activeConvId = item.id
                                showHistory = false
                            },
                            onNewConversation = {
                                newConvCount += 1
                                activeConvId = ""
                                showHistory = false
                            },
                            onDeleteConversation = { id ->
                                conversations = conversations.filterNot { it.id == id }
                            }
                        )
                    } else {
                        var tab by remember { mutableStateOf(READER_TAB_CHAT) }
                        ReaderWorkspaceContent(
                            snapshot = ReaderSnapshotModel("clip", VideoClip("clip")),
                            loadingVideo = false,
                            loadError = null,
                            playerError = null,
                            activeTab = tab,
                            onSelectTab = { tab = it },
                            onRetryLoad = {},
                            onExitVideo = { newConvCount += 1 },
                            onOpenMultiPagePicker = {},
                            onJumpToBilibili = {},
                            onOpenConversationHistory = { showHistory = true },
                            applySystemInsets = false,
                            subtitlesContent = { Text("字幕正文") },
                            chatContent = {
                                ChatPanel(input = ChatPanelInput(messages = longMessages, onRegenerate = { regenerateId = it.id }))
                            }
                        )
                    }
                }
            }
        }

        // Scroll up to item 0 -> floating jump-to-bottom button appears -> clicking returns to bottom
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToIndex(0)
        composeRule.onNodeWithTag("chat_scroll_to_bottom").assertIsDisplayed()
        composeRule.onNodeWithText("字幕").performClick()
        composeRule.onNodeWithText("对话").performClick()
        composeRule.onNodeWithText("第 0 轮提问：请展开讲解架构细节。").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_scroll_to_bottom").assertIsDisplayed().assertHeightIsAtLeast(44.dp).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_scroll_to_bottom").assertDoesNotExist()

        composeRule.onNodeWithTag("chat_msg_regenerate_a_17").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_msg_more_a_17").performScrollTo().performClick()
        composeRule.onNodeWithTag("chat_msg_menu_select_a_17").assertDoesNotExist()
        composeRule.onNodeWithTag("chat_msg_menu_read_a_17").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_auto_read").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_msg_menu_regenerate_a_17").assertIsDisplayed().performClick()
        assertEquals("a_17", regenerateId)

        // Open conversation history -> switch -> reopen -> delete -> new conversation
        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithTag("reader_conversation_history_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_conversation_item_c2").performClick()
        composeRule.waitForIdle()
        assertEquals("c2", activeConvId)

        composeRule.onNodeWithTag("unified_chat_drawer_button").performClick()
        composeRule.onNodeWithTag("reader_conversation_delete_c1").performClick()
        composeRule.waitForIdle()
        assertEquals(listOf("c2"), conversations.map { it.id })
        composeRule.onNodeWithTag("reader_history_new_button").performClick()
        composeRule.waitForIdle()
        assertEquals(1, newConvCount)
        assertEquals("", activeConvId)
    }

    @Test
    fun overviewStartsAtTopAndQuestionsFollowTheCurrentAnswer() {
        val overview = OverviewAnalysisModel.fromJson(
            JSONObject().put("summary", "视频梗概\n" + "详细内容\n".repeat(32) + "最后一章")
                .put("questions", JSONArray().put("这一段为什么重要？"))
        )
        var input by mutableStateOf(
            ChatPanelInput(
                messages = emptyList(),
                overview = {
                    OverviewPanel(
                        overview = overview, activeOverviewTask = null, errorMessage = null,
                        onGenerateOverview = {}, onCancelTask = {}, onJumpToBilibili = {}
                    )
                },
                imeVisibleOverride = false,
                overviewQuestions = overview.questions,
            )
        )
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(Modifier.size(width = 380.dp, height = 540.dp)) { ChatPanel(input) }
            }
        }

        composeRule.onNodeWithText("视频梗概", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("这一段为什么重要？").assertIsNotDisplayed()
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToNode(hasTestTag("chat_quick_prompt_0"))
        composeRule.onNodeWithText("这一段为什么重要？").assertIsDisplayed()
        val refresh = composeRule.onNodeWithTag("reader_overview_refresh").getUnclippedBoundsInRoot()
        val panel = composeRule.onNodeWithTag("reader_overview_panel").getUnclippedBoundsInRoot()
        assertEquals(panel.right.value, refresh.right.value, 1f)
        assertTrue(refresh.bottom <= composeRule.onNodeWithTag("chat_quick_prompt_0").getUnclippedBoundsInRoot().top)
        composeRule.runOnIdle {
            input = input.copy(
                messages = listOf(ChatMessageRecord("u1", "user", "这一段为什么重要？")),
                activeChatTask = ActiveTaskItem(requestId = "turn-1", kind = "chat")
            )
        }
        composeRule.onNodeWithTag("chat_quick_prompt_0").assertDoesNotExist()
        composeRule.runOnIdle {
            val answer = ChatMessageRecord("a1", "assistant", "它解释了成因。", questions = listOf("有哪些例外？"))
            input = input.copy(messages = input.messages + answer, activeChatTask = null)
        }
        composeRule.onNodeWithText("有哪些例外？").assertIsDisplayed()
        composeRule.runOnIdle {
            input = input.copy(autoGenerateQuestions = false, initialQuickPrompts = listOf("固定提问"))
        }
        composeRule.onNodeWithTag("chat_quick_prompt_0").assertDoesNotExist()
        composeRule.runOnIdle { input = input.copy(messages = emptyList()) }
        composeRule.onNodeWithTag("reader_chat_messages").performScrollToNode(hasTestTag("chat_quick_prompt_0"))
        composeRule.onNodeWithText("固定提问").assertIsDisplayed()
        composeRule.onNodeWithText("这一段为什么重要？").assertDoesNotExist()
        composeRule.runOnIdle { input = input.copy(autoGenerateQuestions = true) }
        composeRule.onNodeWithText("这一段为什么重要？").assertIsDisplayed()
    }

    @Test
    fun composerDraftRetainsTextQuoteAttachmentsAndOverridesAcrossTabSwitches() {
        val clipKey = "bilibili|BV1draft|101"
        val snapshot = ReaderSnapshotModel(
            clipKey = clipKey,
            clip = VideoClip(
                clipKey = clipKey,
                bvid = "BV1draft",
                title = "草稿保留测试视频",
                subtitleBody = listOf(SubtitleCue(10.0, 15.0, "核心字幕片段"))
            )
        )
        val seedImage = createTinyWebpAttachment("img-draft", "draft.webp")
        val seedFile = ChatTextAttachment("txt-draft", "draft.md", "text/markdown", 12L, "draft body")
        val seedQuote = ChatQuoteAttachment.fromSubtitleQuote(
            SubtitleQuoteDraft(clipKey = clipKey, text = "核心字幕片段", startSec = 10.0, endSec = 15.0)
        )

        composeRule.setContent {
            var activeTab by remember { mutableStateOf(READER_TAB_CHAT) }
            val draftsByClip = remember {
                mutableStateMapOf(
                    clipKey to ChatComposerDraft(
                        text = "",
                        quote = seedQuote,
                        images = listOf(seedImage),
                        attachments = listOf(seedFile)
                    )
                )
            }

            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.size(width = 390.dp, height = 740.dp)) {
                    ReaderWorkspaceContent(
                        snapshot = snapshot,
                        loadingVideo = false,
                        loadError = null,
                        playerError = null,
                        activeTab = activeTab,
                        onSelectTab = { activeTab = it },
                        onRetryLoad = {},
                        onExitVideo = {},
                        onOpenMultiPagePicker = {},
                        onJumpToBilibili = {},
                        onOpenConversationHistory = {},
                        applySystemInsets = false,
                        subtitlesContent = { Text("字幕页", modifier = Modifier.testTag("tab_subtitles_marker")) },
                        chatContent = {
                            val currentDraft = draftsByClip[clipKey] ?: ChatComposerDraft()
                            ChatPanel(
                                input = ChatPanelInput(
                                    messages = emptyList(),
                                    overview = {
                                        Column {
                                            Text("视频梗概")
                                            Box(Modifier.size(960.dp))
                                            Text("最后一章")
                                        }
                                    },
                                    draft = currentDraft,
                                    modelPicker = ChatModelPicker(
                                        emptyList(), null, ThinkingView("中", emptyList(), null), overridesThinking = true
                                    ),
                                    onDraftChange = { draftsByClip[clipKey] = it }
                                )
                            )
                        }
                    )
                }
            }
        }

        composeRule.onNodeWithTag("reader_chat_input").performTextInput("尚未发送的草稿问题")
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_image_img-draft").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_image_remove_img-draft")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
        composeRule.onNodeWithTag("chat_composer_file_txt-draft").assertIsDisplayed()

        composeRule.onNodeWithText("最后一章").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("字幕").performClick()
        composeRule.onNodeWithTag("tab_subtitles_marker").assertIsDisplayed()
        composeRule.onNodeWithText("对话").performClick()

        composeRule.onNodeWithText("最后一章").assertIsDisplayed()
        composeRule.onNodeWithTag("reader_chat_input").assertTextContains("尚未发送的草稿问题")
        composeRule.onNodeWithTag("reader_chat_quote_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_image_img-draft").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_image_remove_img-draft")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
        composeRule.onNodeWithTag("chat_composer_file_txt-draft").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_model_selector").assertTextContains("中")
    }
}
