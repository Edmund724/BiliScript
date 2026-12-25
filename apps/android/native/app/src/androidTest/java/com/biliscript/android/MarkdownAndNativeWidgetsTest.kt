package com.biliscript.android

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.export.ArtifactExporter
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.ChatMessageRecord
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.chat.ChatPanel
import com.biliscript.android.ui.chat.ChatPanelInput
import com.biliscript.android.ui.markdown.MarkdownBlock
import com.biliscript.android.ui.markdown.MarkdownInlineStyle
import com.biliscript.android.ui.markdown.MarkdownView
import com.biliscript.android.ui.markdown.StreamingMarkdownParser
import com.biliscript.android.ui.markdown.TAG_MARKDOWN_BLOCKQUOTE
import com.biliscript.android.ui.markdown.TAG_MARKDOWN_CODE_BLOCK
import com.biliscript.android.ui.markdown.TAG_MARKDOWN_CODE_COPY
import com.biliscript.android.ui.markdown.TAG_MARKDOWN_TABLE
import com.biliscript.android.ui.markdown.TableAlignment
import com.biliscript.android.ui.markdown.highlightCodeSyntax
import com.biliscript.android.ui.markdown.parseMarkdownBlocks
import com.biliscript.android.ui.markdown.parseMarkdownInline
import com.biliscript.android.ui.richmedia.RichMediaKind
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.EditorialDarkColors
import com.biliscript.android.ui.theme.FlymeLightColors
import com.biliscript.android.ui.widgets.ANKI_TSV_MIME_TYPE
import com.biliscript.android.ui.widgets.CardsWidgetCard
import com.biliscript.android.ui.widgets.ClipsWidgetCard
import com.biliscript.android.ui.widgets.NativeCardsData
import com.biliscript.android.ui.widgets.NativeClipItem
import com.biliscript.android.ui.widgets.NativeClipsData
import com.biliscript.android.ui.widgets.NativeFlashCard
import com.biliscript.android.ui.widgets.NativeQuizData
import com.biliscript.android.ui.widgets.NativeQuizQuestion
import com.biliscript.android.ui.widgets.NativeWidgetKind
import com.biliscript.android.ui.widgets.NativeWidgetResult
import com.biliscript.android.ui.widgets.QuizWidgetCard
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_BACK
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_COUNTER
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_FACE
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_FLIP
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_FRONT
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_NEXT
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_PREV
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_SAVE_TSV
import com.biliscript.android.ui.widgets.TAG_WIDGET_CARDS_SHARE_TSV
import com.biliscript.android.ui.widgets.TAG_WIDGET_CLIP_ITEM_PREFIX
import com.biliscript.android.ui.widgets.TAG_WIDGET_FALLBACK_CARD
import com.biliscript.android.ui.widgets.TAG_WIDGET_QUIZ_EXPLANATION_PREFIX
import com.biliscript.android.ui.widgets.TAG_WIDGET_QUIZ_EXPLAIN_TOGGLE_PREFIX
import com.biliscript.android.ui.widgets.TAG_WIDGET_QUIZ_RESET
import com.biliscript.android.ui.widgets.TAG_WIDGET_QUIZ_SCORE
import com.biliscript.android.ui.widgets.TAG_WIDGET_QUIZ_SUBMIT_PREFIX
import com.biliscript.android.ui.widgets.TAG_WIDGET_STREAMING_SKELETON
import com.biliscript.android.ui.widgets.buildAnkiExport
import com.biliscript.android.ui.widgets.parseNativeWidgetBlock
import com.biliscript.android.ui.widgets.quizOptionTag
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class MarkdownAndNativeWidgetsTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val reader get() = (context.applicationContext as ReaderApplication).reader
    private val samples by lazy {
        InstrumentationRegistry.getInstrumentation().context.assets.open("widget-contract.json")
            .bufferedReader().use { JSONObject(it.readText()) }
    }

    @Test
    fun chatKeepsFlippedCardOnStopAndStartsFreshOnRegeneration() {
        val source = "```biliscript-cards\n" + """[{"front":"正面","back":"背面"}]""" + "\n```"
        val task = ActiveTaskItem("first", "chat", partialText = source)
        val input = mutableStateOf(ChatPanelInput(messages = emptyList(), activeChatTask = task))
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                ChatPanel(input.value)
            }
        }
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithTag(TAG_WIDGET_CARDS_FACE).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FACE).performClick()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertExists()
        val stopped = ChatMessageRecord(
            id = assistantMessageId(task.requestId), role = "assistant", content = source, stopped = true
        )
        composeRule.runOnIdle { input.value = ChatPanelInput(messages = listOf(stopped)) }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertExists()
        composeRule.runOnIdle {
            input.value = ChatPanelInput(messages = emptyList(), activeChatTask = task.copy(requestId = "retry"))
        }
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithTag(TAG_WIDGET_CARDS_FRONT).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertDoesNotExist()
    }

    @Test
    fun streamShowsOnlySkeletonThenKeepsQuizAndCardStateThroughCompletion() {
        val quiz = "```biliscript-quiz\n" + samples.getString("quiz")
        val source = mutableStateOf(quiz)
        val live = mutableStateOf(true)
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    MarkdownView(source.value, isStreaming = live.value, selectable = true)
                }
            }
        }
        composeRule.onNodeWithTag(TAG_WIDGET_STREAMING_SKELETON).assertIsDisplayed()
        composeRule.onNodeWithText("question", substring = true).assertDoesNotExist()
        composeRule.runOnIdle { source.value += "\n```" }
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithTag(quizOptionTag(0, 1)).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(quizOptionTag(0, 1)).performClick()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}0").performClick()
        composeRule.runOnIdle {
            source.value += "\n\n~~~biliscript-cards\n" + """[{"front":"提问","back":"解答"}]""" + "\n~~~"
        }
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithTag(TAG_WIDGET_CARDS_FACE).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FACE).performScrollTo().performClick()
        composeRule.runOnIdle { source.value += "\n\n后续正文" }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertExists()
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).assertTextContains("得分 1 / 1", substring = true)
        composeRule.runOnIdle { live.value = false }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertExists()
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).assertTextContains("得分 1 / 1", substring = true)
        composeRule.runOnIdle { source.value = "~~~biliscript-cards\n" + """[{"front":"新提问","back":"新解答"}]""" }
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithText("新提问").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FRONT).assertExists()
    }

    @Test
    fun streamingMarkdownKeepsBlockBoundariesAcrossChunksAndRetries() {
        val parser = StreamingMarkdownParser()
        val header = "# 标题\r\n\r\n正文\r\n甲 | 乙\r\n-"
        val table = "$header--|---\r\n一 | 二\r"
        val fence = "$table\n\n> 引用\n> - 列表\n\n~~~js\nlet a = 1\n\n# 代码"
        val math = "$fence\n~~~\n\n$$\nx\n\ny"
        val answer = "$math\n$$\n\n末段"
        assertEquals(parseMarkdownBlocks(header, true), parser.parse(header))
        assertEquals(parseMarkdownBlocks(table, true), parser.parse(table))
        assertEquals(parseMarkdownBlocks(fence, true), parser.parse(fence))
        assertEquals(parseMarkdownBlocks(math, true), parser.parse(math))
        assertEquals(parseMarkdownBlocks(answer, true), parser.parse(answer))
        assertEquals(listOf(MarkdownBlock.Paragraph("重新生成")), parser.parse("重新生成"))
    }

    @Test
    fun incompleteInlineMarkupKeepsReadableTextUntilTheLinkIsReady() {
        val source = mutableStateOf("查看 **字幕*")
        val opened = mutableListOf<String>()
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                MarkdownView(source.value, isStreaming = true, onOpenUrl = { opened.add(it) })
            }
        }
        composeRule.onNodeWithText("查看 字幕").assertIsDisplayed()
        composeRule.runOnIdle { source.value += "* 和 `示例" }
        composeRule.onNodeWithText("查看 字幕 和 示例").assertIsDisplayed()
        composeRule.runOnIdle { source.value += "` [原文](https://example" }
        composeRule.onNodeWithText("查看 字幕 和 示例 原文").assertIsDisplayed()
        composeRule.runOnIdle { source.value += ".com/doc)" }
        composeRule.onNodeWithText("查看 字幕 和 示例 原文").performFirstLinkClick()
        assertEquals(listOf("https://example.com/doc"), opened)
    }

    @Test
    fun retainedMarkdownLinksUseTheCurrentVideo() {
        val video = mutableStateOf("A")
        val jumps = mutableListOf<Pair<String, Double>>()
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                val id = video.value
                MarkdownView("[01:25]", onJumpToTime = { jumps.add(id to it) })
            }
        }
        composeRule.runOnIdle { video.value = "B" }
        composeRule.onNodeWithText("[01:25]").performFirstLinkClick()
        assertEquals(listOf("B" to 85.0), jumps)
    }

    @Test
    fun markdownHeadingGroupsWithTheFollowingParagraph() {
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                MarkdownView("上一节正文\n\n### 字幕导出\n\n选择格式\n\n保存文件")
            }
        }
        val previous = composeRule.onNodeWithText("上一节正文").getUnclippedBoundsInRoot()
        val heading = composeRule.onNodeWithText("字幕导出").getUnclippedBoundsInRoot()
        val first = composeRule.onNodeWithText("选择格式").getUnclippedBoundsInRoot()
        val second = composeRule.onNodeWithText("保存文件").getUnclippedBoundsInRoot()
        val paragraphGap = second.top - first.bottom
        assertTrue(heading.top - previous.bottom > paragraphGap)
        assertTrue(first.top - heading.bottom < paragraphGap)
    }

    @Test
    fun markdownParserParsesGfmBlocksRichMediaAndNativeWidgets() {
        val sample = """
            # 一级标题

            ### 三级标题 ###

            普通段落第一行
            普通段落第二行

            > 引用第一句
            > - 引用内列表项

            - 无序一
            - 无序二

            3. 有序起始三
            4. 有序项四

            - [x] 已完成任务
            - [ ] 待完成任务

            ---

            | 维度 | 左对齐 | 居中 | 右对齐 |
            | --- | :--- | :---: | ---: |
            | A \| B | 值1 | 值2 | 100 |

            ```kotlin
            val answer = 42
            ```

            $$
            E = mc^2
            $$

            ```mermaid
            flowchart TD
              A --> B
            ```

            ```svg
            <svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>
            ```

            ```biliscript-clips
            {"clips":[{"title":"开场","range":"00:10-00:40"}]}
            ```

            ```biliscript-quiz
            {"questions":[{"question":"1+1=?","options":["1","2"],"answer":1}]}
            ```

            ```biliscript-cards
            {"cards":[{"front":"Q","back":"A"}]}
            ```
        """.trimIndent()

        val blocks = parseMarkdownBlocks(sample, isStreaming = false)
        val headings = blocks.filterIsInstance<MarkdownBlock.Heading>()
        assertEquals(2, headings.size)
        assertEquals(MarkdownBlock.Heading(1, "一级标题"), headings[0])
        assertEquals(MarkdownBlock.Heading(3, "三级标题"), headings[1])

        val paragraphs = blocks.filterIsInstance<MarkdownBlock.Paragraph>()
        assertEquals(1, paragraphs.size)
        assertEquals("普通段落第一行\n普通段落第二行", paragraphs[0].text)

        val quotes = blocks.filterIsInstance<MarkdownBlock.BlockQuote>()
        assertEquals(1, quotes.size)
        assertEquals(2, quotes[0].blocks.size)
        assertTrue(quotes[0].blocks[0] is MarkdownBlock.Paragraph)
        assertTrue(quotes[0].blocks[1] is MarkdownBlock.BulletList)

        val bulletLists = blocks.filterIsInstance<MarkdownBlock.BulletList>()
        assertEquals(listOf("无序一", "无序二"), bulletLists.single().items)

        val orderedLists = blocks.filterIsInstance<MarkdownBlock.OrderedList>()
        assertEquals(3, orderedLists.single().start)
        assertEquals(listOf("有序起始三", "有序项四"), orderedLists.single().items)

        val taskLists = blocks.filterIsInstance<MarkdownBlock.TaskList>()
        assertEquals(2, taskLists.single().items.size)
        assertTrue(taskLists.single().items[0].checked)
        assertEquals("已完成任务", taskLists.single().items[0].text)
        assertFalse(taskLists.single().items[1].checked)
        assertEquals("待完成任务", taskLists.single().items[1].text)

        assertEquals(1, blocks.filterIsInstance<MarkdownBlock.HorizontalRule>().size)

        val table = blocks.filterIsInstance<MarkdownBlock.Table>().single()
        assertEquals(listOf("维度", "左对齐", "居中", "右对齐"), table.headers)
        assertEquals(
            listOf(TableAlignment.LEFT, TableAlignment.LEFT, TableAlignment.CENTER, TableAlignment.RIGHT),
            table.alignments
        )
        assertEquals(listOf(listOf("A | B", "值1", "值2", "100")), table.rows)

        val codeBlock = blocks.filterIsInstance<MarkdownBlock.CodeBlock>().single()
        assertEquals("kotlin", codeBlock.language)
        assertEquals("val answer = 42", codeBlock.code)
        assertTrue(codeBlock.closed)

        val richBlocks = blocks.filterIsInstance<MarkdownBlock.RichMedia>()
        assertEquals(3, richBlocks.size)
        assertEquals(RichMediaKind.MATH, richBlocks[0].spec.kind)
        assertTrue(richBlocks[0].spec.closed)
        assertEquals(RichMediaKind.MERMAID, richBlocks[1].spec.kind)
        assertEquals(RichMediaKind.SVG, richBlocks[2].spec.kind)

        val widgetBlocks = blocks.filterIsInstance<MarkdownBlock.NativeWidget>()
        assertEquals(3, widgetBlocks.size)
        assertEquals(NativeWidgetKind.CLIPS, widgetBlocks[0].kind)
        assertEquals(NativeWidgetKind.QUIZ, widgetBlocks[1].kind)
        assertEquals(NativeWidgetKind.CARDS, widgetBlocks[2].kind)
        assertTrue(widgetBlocks.all { it.closed })

        // Streaming unclosed fences for rich media and native widgets
        val streamingRich = parseMarkdownBlocks("说明\n```latex\nx^2 + y^2", isStreaming = true)
            .filterIsInstance<MarkdownBlock.RichMedia>()
            .single()
        assertEquals(RichMediaKind.MATH, streamingRich.spec.kind)
        assertFalse(streamingRich.spec.closed)

        val streamingWidget = parseMarkdownBlocks("说明\n```biliscript-quiz\n{\"questions\":[", isStreaming = true)
            .filterIsInstance<MarkdownBlock.NativeWidget>()
            .single()
        assertEquals(NativeWidgetKind.QUIZ, streamingWidget.kind)
        assertFalse(streamingWidget.closed)
    }

    @Test
    fun markdownInlineParserStylesFormattingMathLinksAndClickableTimestamps() {
        val style = MarkdownInlineStyle(
            textColor = FlymeLightColors.textPrimary,
            accentColor = FlymeLightColors.accent,
            timeAccentColor = FlymeLightColors.timeAccent,
            codeTextColor = FlymeLightColors.textPrimary,
            codeBackground = FlymeLightColors.surface2
        )
        val jumped = mutableListOf<Double>()
        val opened = mutableListOf<String>()

        val text = "查看 **加粗** *斜体* ~~删除~~ `val x = 1` 与 [文档](https://example.com/docs) " +
            "及 [禁用](javascript:alert(1))；价格\$100与\\\$50保留，" +
            "公式\$E = mc^2\$推导且\$\\alpha \\le \\beta\$结论；" +
            "跳转 [01:25]、[1:02:05]、`00:45`、`01:02:05`。"

        val annotated = parseMarkdownInline(
            text = text,
            style = style,
            onJumpToTime = { jumped.add(it) },
            onOpenUrl = { opened.add(it) }
        )

        assertTrue(annotated.text.contains("加粗"))
        assertTrue(annotated.text.contains("斜体"))
        assertTrue(annotated.text.contains("删除"))
        assertTrue(annotated.text.contains("val x = 1"))
        assertTrue(annotated.text.contains("$100"))
        assertTrue(annotated.text.contains("$50"))
        assertTrue(annotated.text.contains("E = mc2"))
        assertTrue(annotated.text.contains("α ≤ β"))

        assertTrue(annotated.spanStyles.any { it.item.fontWeight == FontWeight.SemiBold })
        assertTrue(annotated.spanStyles.any { it.item.fontStyle == FontStyle.Italic })
        assertTrue(annotated.spanStyles.any { it.item.textDecoration == TextDecoration.LineThrough })
        assertTrue(annotated.spanStyles.any { it.item.baselineShift == BaselineShift.Superscript })

        val links = annotated.getLinkAnnotations(0, annotated.length)
        val urlLinks = links.map { it.item }.filterIsInstance<LinkAnnotation.Url>()
        assertEquals(1, urlLinks.size)
        assertEquals("https://example.com/docs", urlLinks[0].url)
        urlLinks[0].linkInteractionListener?.onClick(urlLinks[0])
        assertEquals(listOf("https://example.com/docs"), opened)

        val timestampLinks = links.map { it.item }.filterIsInstance<LinkAnnotation.Clickable>()
        assertEquals(4, timestampLinks.size)
        timestampLinks.forEach { link ->
            assertEquals(FlymeLightColors.timeAccent, link.styles?.style?.color)
            assertEquals("tnum", link.styles?.style?.fontFeatureSettings)
            link.linkInteractionListener?.onClick(link)
        }
        assertEquals(listOf(85.0, 3725.0, 45.0, 3725.0), jumped)
    }

    @Test
    fun syntaxHighlighterTokenizesSupportedLanguagesUsingThemeTokens() {
        val samples = listOf(
            "kotlin" to "fun add(a: Int): Int = a + 42 // comment\nval s = \"hi\"",
            "ts" to "const label = 'ok'; // note\nexport function run() { return 7; }",
            "python" to "def solve(n):\n    # calc\n    return \"done\" if n > 0 else 0",
            "json" to "{\"title\": \"demo\", \"count\": 12, \"ok\": true}",
            "bash" to "# run\nexport PORT=8080\necho \"\$PORT\"",
            "sql" to "SELECT count FROM items WHERE id = 9 -- filter",
            "html" to "<!-- tip --><div class=\"card\">12</div>",
            "css" to "@media screen { .card { margin-top: 12px; color: #fff; } /* end */ }"
        )

        for (paletteColors in listOf(FlymeLightColors, EditorialDarkColors)) {
            for ((lang, code) in samples) {
                val highlighted = highlightCodeSyntax(code, lang, paletteColors)
                assertEquals(code, highlighted.text)
                assertTrue("Expected highlighted spans for $lang", highlighted.spanStyles.size >= 3)
                assertTrue(
                    "Expected at least one semantic token color for $lang",
                    highlighted.spanStyles.any { span ->
                        span.item.color == paletteColors.accent ||
                            span.item.color == paletteColors.success ||
                            span.item.color == paletteColors.warn ||
                            span.item.color == paletteColors.timeAccent ||
                            span.item.color == paletteColors.textFaint
                    }
                )
            }
        }
    }

    @Test
    fun nativeWidgetSchemaRepairsJsonNormalizesWidgetsAndFormatsAnkiTsvByteForByte() = runBlocking {
        // 1. Tolerant JSON repair (fence wrapper + trailing comma + smart quotes + range formats)
        val messyClips = """
            ```json
            {
              “title”: “核心片段”,
              "highlight": "建议先看第 1 段",
              "clips": [
                {"title": "范围横杠", "range": "01:10-02:05", "summary": "第一段说明"},
                {"title": "范围波浪", "range": "02:10 ~ 03:00", "summary": "第二段说明"},
                {"title": "范围数组", "range": ["03:05", "04:00"]},
                {"title": "数值起止", "from": 250, "to": 310},
                {"title": "过短被忽略", "from": 10, "to": 10.4},
              ],
            }
            ```
        """.trimIndent()

        val clipsData = (reader.parseNativeWidgetBlock(NativeWidgetKind.CLIPS, messyClips) as NativeWidgetResult.Clips).data
        assertEquals("核心片段", clipsData.title)
        assertEquals("建议先看第 1 段", clipsData.highlight)
        assertEquals(4, clipsData.clips.size)
        assertEquals(70.0, clipsData.clips[0].from, 0.001)
        assertEquals(125.0, clipsData.clips[0].to, 0.001)
        assertEquals(130.0, clipsData.clips[1].from, 0.001)
        assertEquals(180.0, clipsData.clips[1].to, 0.001)
        assertEquals(185.0, clipsData.clips[2].from, 0.001)
        assertEquals(240.0, clipsData.clips[2].to, 0.001)
        assertEquals(250.0, clipsData.clips[3].from, 0.001)
        assertEquals(310.0, clipsData.clips[3].to, 0.001)

        val sampleClips = reader.parseNativeWidgetBlock(NativeWidgetKind.CLIPS, samples.getString("clips"))
        assertEquals(NativeClipItem("clip-1", "精华", "", 70.0, 125.0), (sampleClips as NativeWidgetResult.Clips).data.clips.single())

        val quizJson = """
            {
              "title": "随堂测验",
              "questions": [
                {
                  "question": "哪个选项正确？",
                  "options": ["A. 选项一", "B. 选项二", "C. 选项三"],
                  "answer": "B",
                  "explanation": "因为 B 满足条件",
                  "timestamp": "01:30"
                },
                {
                  "type": "multi",
                  "question": "选出全部正确答案",
                  "options": ["一", "二", "三", "四", "五", "六", "七", "八", "九"],
                  "answer": "AC",
                  "explanation": "A 和 C 均正确"
                }
              ]
            }
        """.trimIndent()
        val quizData = (reader.parseNativeWidgetBlock(NativeWidgetKind.QUIZ, quizJson) as NativeWidgetResult.Quiz).data
        assertEquals(2, quizData.questions.size)
        assertEquals("single", quizData.questions[0].type)
        assertEquals(listOf(1), quizData.questions[0].answer)
        assertEquals(90.0, quizData.questions[0].timestamp!!, 0.001)
        assertEquals("multi", quizData.questions[1].type)
        assertEquals(8, quizData.questions[1].options.size)
        assertEquals(listOf(0, 2), quizData.questions[1].answer)

        val invalid = reader.parseNativeWidgetBlock(NativeWidgetKind.QUIZ, samples.getString("invalid"))
        assertEquals(listOf("question: 缺少选项"), (invalid as NativeWidgetResult.Invalid).lines)
        val interrupted = reader.parseNativeWidgetBlock(NativeWidgetKind.QUIZ, samples.getString("interruptedQuiz"))
        assertEquals("完整题", (interrupted as NativeWidgetResult.Quiz).data.questions.single().question)

        val result = reader.parseNativeWidgetBlock(NativeWidgetKind.CARDS, samples.getString("cards"))
        val cardsData = (result as NativeWidgetResult.Cards).data
        val file = reader.buildAnkiExport(cardsData, "视频标题")
        val expectedTsv = samples.getString("content")
        assertEquals(expectedTsv, file.content)
        assertEquals(samples.getString("filename"), file.filename)
        val untitled = NativeCardsData(cards = cardsData.cards)
        assertEquals("a-b-c-anki.tsv", reader.buildAnkiExport(untitled, "  a/b:c*?  ").filename)
        assertEquals("biliscript-cards-anki.tsv", reader.buildAnkiExport(untitled, "///").filename)

        val exportedFile = ArtifactExporter.writeTempExportFile(context, file.filename, file.content)
        try {
            assertTrue(exportedFile.exists())
            assertEquals(expectedTsv, exportedFile.readText(Charsets.UTF_8))
            val chooserIntent = ArtifactExporter.createShareIntent(
                context = context,
                file = exportedFile,
                mimeType = ANKI_TSV_MIME_TYPE,
                chooserTitle = "分享 Anki 闪卡"
            )
            assertEquals(Intent.ACTION_CHOOSER, chooserIntent.action)
            val sendIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                chooserIntent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            } else {
                @Suppress("DEPRECATION")
                chooserIntent.getParcelableExtra(Intent.EXTRA_INTENT)
            }
            assertNotNull(sendIntent)
            assertEquals(ANKI_TSV_MIME_TYPE, sendIntent!!.type)
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                sendIntent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                sendIntent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            assertNotNull(streamUri)
            assertEquals("${context.packageName}.fileprovider", streamUri!!.authority)
        } finally {
            exportedFile.delete()
        }
    }

    @Test
    fun markdownViewRendersGfmSelectableCodeCopyTableAndClickableTimestamp() {
        val jumped = mutableListOf<Double>()
        val markdown = """
            ## 架构总览

            点击跳转 [01:25] 查看公式 ${'$'}E = mc^2${'$'} 推导。

            > 保持单层分组，禁用卡片嵌套。

            - [x] GFM 表格与代码高亮
            - [ ] 流式小组件

            | 模块 | 职责 | 状态 |
            | --- | :---: | ---: |
            | Markdown | 块级解析 | 就绪 |

            ```kotlin
            fun greet(name: String) = "hello ${'$'}name"
            ```

            ```biliscript-clips
            {"clips":[{"title":"流式中
        """.trimIndent()

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Column(
                    modifier = Modifier
                        .width(360.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    MarkdownView(
                        markdown = markdown,
                        isStreaming = true,
                        selectable = true,
                        onJumpToTime = { jumped.add(it) }
                    )
                }
            }
        }

        composeRule.onNodeWithText("架构总览").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MARKDOWN_BLOCKQUOTE).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MARKDOWN_TABLE).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MARKDOWN_CODE_BLOCK).performScrollTo().assertIsDisplayed()

        composeRule.onNodeWithText("[01:25]", substring = true).performFirstLinkClick()
        assertEquals(listOf(85.0), jumped)

        val copyNode = composeRule.onNodeWithTag(TAG_MARKDOWN_CODE_COPY)
        copyNode.performScrollTo()
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
        composeRule.mainClock.autoAdvance = false
        copyNode.performClick()
        composeRule.mainClock.advanceTimeBy(100L)
        composeRule.onNodeWithText("已复制").assertIsDisplayed()
        composeRule.mainClock.autoAdvance = true
        composeRule.waitForIdle()

        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val copiedText = clipboard.primaryClip?.getItemAt(0)?.text?.toString()
        assertEquals("fun greet(name: String) = \"hello \$name\"", copiedText)

        composeRule.onNodeWithTag(TAG_WIDGET_STREAMING_SKELETON).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun foldingLongCodeKeepsTheFullClipboardAndSurvivesCompletion() {
        val code = "val sample = 1\n".repeat(24) + "println(sample)"
        val live = mutableStateOf(true)
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.EDITORIAL) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    MarkdownView("```kotlin\n$code\n```", isStreaming = live.value, selectable = true)
                }
            }
        }
        composeRule.onNodeWithText("展开全部代码").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MARKDOWN_CODE_COPY).performClick()
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        assertEquals(code, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        composeRule.onNodeWithText("展开全部代码").performClick()
        composeRule.runOnIdle { live.value = false }
        composeRule.onNodeWithText("收起代码").performScrollTo().performClick()
        composeRule.onNodeWithText("展开全部代码").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun clipsWidgetCardJumpsToClipStartAndHandlesStreamingAndInvalidFallback() {
        val jumped = mutableListOf<Double>()
        val clipsData = NativeClipsData(
            title = "高能片段",
            highlight = "重点看第 1 段架构拆解",
            clips = listOf(
                NativeClipItem("c1", "架构拆解", "说明渲染流水线", from = 70.0, to = 125.0),
                NativeClipItem("c2", "性能对比", "展示帧率曲线", from = 130.0, to = 190.0)
            )
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                Column(
                    modifier = Modifier
                        .width(360.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    ClipsWidgetCard(data = clipsData, onJumpToTime = { jumped.add(it) })
                    MarkdownView("```biliscript-clips\nraw broken clips text\n```\n\n```biliscript-clips\n{", isStreaming = true)
                }
            }
        }

        composeRule.onNodeWithText("高能片段").assertIsDisplayed()
        composeRule.onNodeWithText("重点看第 1 段架构拆解").assertIsDisplayed()

        composeRule.onNodeWithTag("${TAG_WIDGET_CLIP_ITEM_PREFIX}0")
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.onNodeWithTag("${TAG_WIDGET_CLIP_ITEM_PREFIX}1")
            .assertHeightIsAtLeast(44.dp)
            .performClick()

        assertEquals(listOf(70.0, 130.0), jumped)
        composeRule.onNodeWithTag(TAG_WIDGET_STREAMING_SKELETON).performScrollTo().assertIsDisplayed()
        composeRule.waitUntil(5_000L) {
            composeRule.onAllNodesWithTag(TAG_WIDGET_FALLBACK_CARD).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(TAG_WIDGET_FALLBACK_CARD).performScrollTo().assertIsDisplayed()
    }

    @Test
    fun quizWidgetCardHandlesSingleAndMultiChoiceCheckExplanationAndReset() {
        val jumped = mutableListOf<Double>()
        val quizData = NativeQuizData(
            title = "随堂小测",
            questions = listOf(
                NativeQuizQuestion(
                    id = "q1",
                    type = "single",
                    question = "Compose 中用于三维翻转的修饰符是？",
                    options = listOf("clip", "graphicsLayer", "shadow"),
                    answer = listOf(1),
                    explanation = "使用 graphicsLayer 设置 rotationY 与 cameraDistance。",
                    timestamp = 95.0
                ),
                NativeQuizQuestion(
                    id = "q1",
                    type = "multi",
                    question = "下列哪些属于合法原生小组件？",
                    options = listOf("clips", "quiz", "marquee"),
                    answer = listOf(0, 1),
                    explanation = "仅支持 clips、quiz、cards 三类组件。"
                )
            )
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Column(
                    modifier = Modifier
                        .width(360.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    QuizWidgetCard(data = quizData, onJumpToTime = { jumped.add(it) })
                }
            }
        }

        // Submit disabled before selection
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}0").assertIsNotEnabled()

        // Single-choice Q1: pick correct option (1) & submit
        composeRule.onNodeWithTag(quizOptionTag(0, 1))
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}0").performClick()

        composeRule.onNodeWithText("回答正确").assertIsDisplayed()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_EXPLANATION_PREFIX}0").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).assertTextContains("得分 1 / 2", substring = true)

        // Collapse then expand explanation
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_EXPLAIN_TOGGLE_PREFIX}0").performClick()
        assertTrue(
            composeRule.onAllNodesWithTag("${TAG_WIDGET_QUIZ_EXPLANATION_PREFIX}0")
                .fetchSemanticsNodes()
                .isEmpty()
        )
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_EXPLAIN_TOGGLE_PREFIX}0").performClick()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_EXPLANATION_PREFIX}0").assertIsDisplayed()

        // Timestamp jump on Q1
        composeRule.onNodeWithText("01:35").performClick()
        assertEquals(listOf(95.0), jumped)

        // Multi-choice Q2: pick wrong combo (0 and 2) & submit
        composeRule.onNodeWithTag(quizOptionTag(1, 0)).performScrollTo().performClick()
        composeRule.onNodeWithTag(quizOptionTag(1, 2)).performScrollTo().performClick()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_SUBMIT_PREFIX}1").performScrollTo().performClick()

        composeRule.onNodeWithText("回答有误").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("${TAG_WIDGET_QUIZ_EXPLANATION_PREFIX}1").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).performScrollTo()
            .assertTextContains("得分 1 / 2 · 已提交 2 题")

        // Reset clears submissions and score
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_RESET).performScrollTo().performClick()
        composeRule.onNodeWithTag(TAG_WIDGET_QUIZ_SCORE).assertTextContains("2 道题")
    }

    @Test
    fun cardsWidgetCardFlips3DNavigatesDeckAndExportsAnkiTsv() {
        val jumped = mutableListOf<Double>()
        var sharedFile: File? = null
        var sharedIntent: Intent? = null

        val cardsData = NativeCardsData(
            title = "渲染原理闪卡",
            deck = "Android_Compose",
            cards = listOf(
                NativeFlashCard(
                    id = "card-1",
                    front = "为什么 3D 翻转背面要再旋转 180 度？",
                    back = "抵消容器 180 度翻转造成的文字水平镜像。",
                    timestamp = 140.0,
                    tags = listOf("动画", "3D")
                ),
                NativeFlashCard(
                    id = "card-2",
                    front = "Anki TSV 的第一行声明是什么？",
                    back = "#separator:tab",
                    tags = listOf("Anki")
                )
            )
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.EDITORIAL) {
                Column(
                    modifier = Modifier
                        .width(360.dp)
                        .verticalScroll(rememberScrollState())
                ) {
                    CardsWidgetCard(
                        data = cardsData,
                        videoTitle = "Compose 动画实战",
                        onJumpToTime = { jumped.add(it) },
                        onShareTsvFile = { file, intent ->
                            sharedFile = file
                            sharedIntent = intent
                        }
                    )
                }
            }
        }

        // Front face initially visible
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_COUNTER).assertTextContains("1 / 2")
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FRONT).assertIsDisplayed()
        composeRule.onNodeWithText("为什么 3D 翻转背面要再旋转 180 度？").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_PREV).assertIsNotEnabled()

        // Tap face -> 3D flip to back face
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FACE).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_BACK).assertIsDisplayed()
        composeRule.onNodeWithText("抵消容器 180 度翻转造成的文字水平镜像。").assertIsDisplayed()

        // Tap explicit flip button -> back to front face
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FLIP)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_FRONT).assertIsDisplayed()

        // Click timestamp jump pill
        composeRule.onNodeWithText("02:20").performClick()
        assertEquals(listOf(140.0), jumped)

        // Navigate to card 2
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_NEXT)
            .assertWidthIsAtLeast(44.dp)
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_COUNTER).assertTextContains("2 / 2")
        composeRule.onNodeWithText("Anki TSV 的第一行声明是什么？").assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_NEXT).assertIsNotEnabled()

        // Trigger Anki TSV share & check Save button touch target
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_SAVE_TSV)
            .assertHeightIsAtLeast(44.dp)
            .assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_WIDGET_CARDS_SHARE_TSV)
            .assertHeightIsAtLeast(44.dp)
            .performClick()

        composeRule.waitUntil(5_000L) { sharedFile != null && sharedIntent != null }
        val exported = sharedFile
        try {
            assertNotNull(exported)
            assertTrue(exported!!.exists())
            assertEquals("Android_Compose-anki.tsv", exported.name)
            assertTrue(exported.readText(Charsets.UTF_8).endsWith(
                "Anki TSV 的第一行声明是什么？\t#separator:tab\tBiliScript Android_Compose Anki\n"
            ))
            assertNotNull(sharedIntent)
            assertEquals(Intent.ACTION_CHOOSER, sharedIntent!!.action)
        } finally {
            exported?.delete()
        }
    }
}
