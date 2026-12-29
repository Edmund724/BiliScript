package com.biliscript.android

import android.content.ClipboardManager
import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.mobile.markdown.MarkdownBlock
import com.biliscript.mobile.markdown.MarkdownView
import com.biliscript.mobile.markdown.parseMarkdownBlocks
import com.biliscript.mobile.richmedia.INLINE_MATH_TAG
import com.biliscript.mobile.richmedia.RichMediaBlockCard
import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaKind
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
import com.biliscript.mobile.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.RichMediaUrlPolicy
import com.biliscript.mobile.richmedia.TAG_FULLSCREEN_RICH_MEDIA_CLOSE
import com.biliscript.mobile.richmedia.TAG_FULLSCREEN_RICH_MEDIA_DIALOG
import com.biliscript.mobile.richmedia.TAG_MATH_BLOCK
import com.biliscript.mobile.richmedia.TAG_MATH_INLINE
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_EXPAND
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_FALLBACK
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_IMAGE
import com.biliscript.mobile.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.mobile.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.mobile.richmedia.splitRichMediaSegments
import com.biliscript.mobile.richmedia.toRichMediaThemeSnapshot
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTypography
import com.biliscript.mobile.theme.EditorialLightColors
import com.biliscript.mobile.theme.FlymeDarkColors
import com.biliscript.mobile.theme.FlymeLightColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RichMediaSandboxTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Before
    fun setUp() {
        RichMediaSandboxEngine.cache.clear()
        RichMediaSandboxEngine.resetMetricsForTest()
    }

    @Test
    fun urlPolicyAllowsOnlyLocalRichMediaAssetsAndBlocksExternalOrigins() {
        assertTrue(RichMediaUrlPolicy.isAllowedLocalAsset(RichMediaUrlPolicy.ENTRY_URL))
        assertTrue(
            RichMediaUrlPolicy.isAllowedLocalAsset(
                "https://appassets.androidplatform.net/assets/rich-media/main.js"
            )
        )
        assertTrue(
            RichMediaUrlPolicy.isAllowedLocalAsset(
                "https://appassets.androidplatform.net/assets/rich-media/styles.css"
            )
        )
        assertTrue(RichMediaUrlPolicy.isAllowedInitialNavigation("about:blank"))

        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("https://example.com/x.png"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("http://appassets.androidplatform.net/assets/rich-media/index.html"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("http://example.com/script.js"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("file:///android_asset/rich-media/index.html"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("content://com.biliscript.android.fileprovider/exports/a.txt"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("javascript:alert(1)"))
        assertFalse(RichMediaUrlPolicy.isAllowedLocalAsset("https://appassets.androidplatform.net/assets/biliscript-core.js"))
        assertFalse(
            RichMediaUrlPolicy.isAllowedLocalAsset(
                "https://appassets.androidplatform.net/assets/rich-media/../biliscript-core.js"
            )
        )
        assertFalse(
            RichMediaUrlPolicy.isAllowedLocalAsset(
                "https://appassets.androidplatform.net/assets/rich-media/%2e%2e/biliscript-core.js"
            )
        )

        val blocked = RichMediaSandboxEngine.interceptRequest(context, Uri.parse("https://example.com/x.png"))
        assertEquals(403, blocked.statusCode)
        assertEquals(1, RichMediaSandboxEngine.blockedExternalRequests)

        val allowed = RichMediaSandboxEngine.interceptRequest(context, Uri.parse(RichMediaUrlPolicy.ENTRY_URL))
        assertEquals(200, allowed.statusCode)
        val htmlText = allowed.data.bufferedReader().use { it.readText() }
        assertTrue(htmlText.contains("Content-Security-Policy"))
    }

    @Test
    fun sandboxRendersMermaidAndSanitizedSvgWithThemeAwareCaching() = runBlocking {
        val flymeLight = FlymeLightColors.toRichMediaThemeSnapshot(BiliScriptTypography(ReaderPalette.FLYME, 100))
        val flymeDark = FlymeDarkColors.toRichMediaThemeSnapshot(BiliScriptTypography(ReaderPalette.FLYME, 100))
        val editorialLight = EditorialLightColors.toRichMediaThemeSnapshot(BiliScriptTypography(ReaderPalette.EDITORIAL, 100))
        val flymeLargeFont = FlymeLightColors.toRichMediaThemeSnapshot(BiliScriptTypography(ReaderPalette.FLYME, 120))

        val mermaidSpec = RichMediaBlockSpec(
            kind = RichMediaKind.MERMAID,
            source = "flowchart TD\n  A[输入视频] --> B[解析字幕]\n  B --> C[生成概览]",
            closed = true
        )
        val mermaidBmp = RichMediaSandboxEngine.renderSnapshot(context, mermaidSpec, 720, flymeLight).getOrThrow()
        assertTrue(mermaidBmp.width > 0)
        assertTrue(mermaidBmp.height > 0)
        assertEquals(android.graphics.Color.parseColor(flymeLight.cardHex), mermaidBmp.getPixel(0, 0))

        assertSame(mermaidBmp, RichMediaSandboxEngine.renderSnapshot(context, mermaidSpec, 720, flymeLight).getOrThrow())
        assertEquals(1, RichMediaSandboxEngine.renderCount)
        assertEquals(1, RichMediaSandboxEngine.cacheHitCount)
        val cache = RichMediaSandboxEngine.cache
        val lightKey = cache.buildCacheKey(mermaidSpec, 720, flymeLight)
        assertNotEquals(lightKey, cache.buildCacheKey(mermaidSpec, 720, flymeDark))
        assertNotEquals(lightKey, cache.buildCacheKey(mermaidSpec, 720, editorialLight))
        assertNotEquals(lightKey, cache.buildCacheKey(mermaidSpec, 720, flymeLargeFont))
        val dark = RichMediaSandboxEngine.renderSnapshot(context, mermaidSpec, 720, flymeDark).getOrThrow()
        assertEquals(android.graphics.Color.parseColor(flymeDark.cardHex), dark.getPixel(0, 0))
        assertEquals(2, RichMediaSandboxEngine.renderCount)

        val sequenceSpec = mermaidSpec.copy(source = "sequenceDiagram\n  读者->>助手: 读取字幕\n  助手-->>读者: 返回章节")
        val sequenceBmp = RichMediaSandboxEngine.renderSnapshot(context, sequenceSpec, 360, flymeDark).getOrThrow()
        assertTrue(sequenceBmp.width > 0 && sequenceBmp.height > 0)

        val blockedBeforeSvg = RichMediaSandboxEngine.blockedExternalRequests
        val svgSpec = RichMediaBlockSpec(
            kind = RichMediaKind.SVG,
            source = """
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120">
                  <rect x="8" y="8" width="224" height="104" rx="12" fill="#006cd8" />
                  <img src="https://example.com/x.png" />
                  <script>fetch("https://example.com/leak")</script>
                  <text x="120" y="68" text-anchor="middle" fill="#ffffff" font-size="18">SVG OK</text>
                </svg>
            """.trimIndent(),
            closed = true
        )
        val svgBmp = RichMediaSandboxEngine.renderSnapshot(context, svgSpec, 720, flymeLight).getOrThrow()
        assertTrue(svgBmp.width > 0)
        assertTrue(svgBmp.height > 0)
        assertEquals(blockedBeforeSvg, RichMediaSandboxEngine.blockedExternalRequests)
    }

    @Test
    fun inlineMathPreservesParagraphFlowAndIgnoresCurrency() {
        val sample = "成本 \$100 与 \$3.50，能量 \$E = mc^2\$ 和 \$\\alpha + \\beta \\le \\gamma\$，另含 \\\$50 与 `\$x\$`。"
        val annotated = parseInlineMathToAnnotatedString(sample)
        assertTrue(annotated.text.contains("成本 \$100 与 \$3.50"))
        assertTrue(annotated.text.contains("另含 \$50 与 \$x\$"))
        assertEquals(
            listOf("E = mc^2", "\\alpha + \\beta \\le \\gamma"),
            annotated.getStringAnnotations(INLINE_MATH_TAG, 0, annotated.length).map { it.item }
        )
    }

    @Test
    fun splitRichMediaSegmentsDistinguishesClosedAndStreamingBlocks() {
        val closedMarkdown = """
            前导段落包含行内公式 ${'$'}E = mc^2${'$'}。

            $$
            \int_0^1 x^2 dx = \frac{1}{3}
            $$

            ```mermaid
            flowchart LR
              A --> B
            ```

            ```svg
            <svg viewBox="0 0 100 40"><rect width="100" height="40"/></svg>
            ```

            结尾段落。
        """.trimIndent()

        val closedSegments = splitRichMediaSegments(closedMarkdown, isStreaming = false)
        val blocks = closedSegments.filterIsInstance<RichMediaSegment.Block>()
        assertEquals(3, blocks.size)
        assertEquals(RichMediaKind.MATH, blocks[0].spec.kind)
        assertTrue(blocks[0].spec.closed)
        assertEquals(RichMediaKind.MERMAID, blocks[1].spec.kind)
        assertTrue(blocks[1].spec.closed)
        assertEquals(RichMediaKind.SVG, blocks[2].spec.kind)
        assertTrue(blocks[2].spec.closed)

        val streamingMarkdown = "说明文字\n```mermaid\nflowchart TD\n  A --> B"
        val streamingSegments = splitRichMediaSegments(streamingMarkdown, isStreaming = true)
        val streamingBlocks = streamingSegments.filterIsInstance<RichMediaSegment.Block>()
        assertEquals(1, streamingBlocks.size)
        assertEquals(RichMediaKind.MERMAID, streamingBlocks[0].spec.kind)
        assertFalse(streamingBlocks[0].spec.closed)

        val streamingMath = "推导中\n$$\nx^2 + y^2"
        val streamingMathBlocks = splitRichMediaSegments(streamingMath, isStreaming = true)
            .filterIsInstance<RichMediaSegment.Block>()
        assertEquals(1, streamingMathBlocks.size)
        assertEquals(RichMediaKind.MATH, streamingMathBlocks[0].spec.kind)
        assertFalse(streamingMathBlocks[0].spec.closed)

        val mixedInline = "能量 \$E = mc^2\$ 和矩阵 \$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}\$ 都保留在段落里。"
        assertEquals(listOf(RichMediaSegment.Text(mixedInline)), splitRichMediaSegments(mixedInline))
        assertEquals(listOf(MarkdownBlock.Paragraph(mixedInline)), parseMarkdownBlocks(mixedInline))
    }

    @Test
    fun renderSnapshotPropagatesCancellationExceptionAndTrimMemoryClearsCache() = runBlocking {
        val flymeLight = FlymeLightColors.toRichMediaThemeSnapshot(BiliScriptTypography(ReaderPalette.FLYME, 100))
        val graph = RichMediaBlockSpec(
            kind = RichMediaKind.MERMAID,
            source = "graph LR\n  A --> B",
            closed = true
        )
        // Populate cache then verify onTrimMemory clears it
        val initial = RichMediaSandboxEngine.renderSnapshot(context, graph, 720, flymeLight).getOrThrow()
        assertTrue(initial.width > 0)
        val key = RichMediaSandboxEngine.cache.buildCacheKey(graph, 720, flymeLight)
        assertTrue(RichMediaSandboxEngine.cache.get(key) != null)
        RichMediaSandboxEngine.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
        assertNull(RichMediaSandboxEngine.cache.get(key))

        // Destroy idle WebView so next renderSnapshot suspends during WebView startup/render
        composeRule.runOnUiThread { RichMediaSandboxEngine.destroy() }

        val cancelSpec = RichMediaBlockSpec(
            kind = RichMediaKind.MERMAID,
            source = "flowchart TD\n  A[Start] --> B[Step 1]\n  B --> C[Step 2]\n  C --> D[Step 3]\n  D --> E[Done]",
            closed = true
        )
        var returnedResult: Result<Bitmap>? = null
        var caughtCancellation = false
        val job = launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
            try {
                returnedResult = RichMediaSandboxEngine.renderSnapshot(context, cancelSpec, 720, flymeLight)
            } catch (ce: CancellationException) {
                caughtCancellation = true
                throw ce
            }
        }
        job.cancel()
        job.join()

        assertTrue("CancellationException must not be swallowed by renderSnapshot", caughtCancellation)
        assertNull("Cancelled renderSnapshot must not return Result.failure", returnedResult)

        // Sandbox must remain healthy and render subsequent requests cleanly
        val recovered = RichMediaSandboxEngine.renderSnapshot(context, graph, 720, flymeLight).getOrThrow()
        assertTrue(recovered.width > 0 && recovered.height > 0)
    }

    @Test
    fun unclosedBlockCopiesSourceWithoutInvokingWebView() {
        val unclosedSpec = RichMediaBlockSpec(
            kind = RichMediaKind.MERMAID,
            source = "flowchart TD\n  A -->",
            closed = false
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(modifier = Modifier.width(340.dp)) {
                    RichMediaBlockCard(spec = unclosedSpec)
                }
            }
        }

        composeRule.onNodeWithTag(TAG_RICH_MEDIA_SKELETON).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("复制 Mermaid 源码").performClick()
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        assertEquals(unclosedSpec.source, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        assertEquals(0, RichMediaSandboxEngine.renderCount)
    }

    @Test
    fun blockEquationIsCenteredOnTheReadingCanvas() {
        val formula = """\sum_{k=0}^{255} k = \frac{255 \times 256}{2} = 32640"""
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Box(Modifier.width(340.dp).background(BiliScriptTheme.colors.canvas)) {
                    MarkdownView("\$\$${formula}\$\$")
                }
            }
        }
        val image = composeRule.onNodeWithTag(TAG_MATH_BLOCK).captureToImage().asAndroidBitmap()
        assertEquals(0, RichMediaSandboxEngine.renderCount)
        val pixels = IntArray(image.width * image.height)
        image.getPixels(pixels, 0, image.width, 0, 0, image.width, image.height)
        val canvas = FlymeLightColors.canvas.toArgb()
        val ink = pixels.indices.filter { pixels[it] != canvas }
        assertTrue("公式不可为空", ink.isNotEmpty())
        val left = ink.minOf { it % image.width }
        val right = image.width - 1 - ink.maxOf { it % image.width }
        assertTrue("公式两侧应露出正文底色", minOf(left, right) > image.width / 12)
        assertEquals("公式左右留白", left.toDouble(), right.toDouble(), image.width * 0.04)
    }

    @Test
    fun inlineFractionStaysCompactAndUsesNativeLayout() {
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                Column(Modifier.width(320.dp)) {
                    Text("当概率为一半时", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.testTag("reference_line"))
                    MarkdownView("当概率为 \$\\frac{1}{2}\$ 时")
                }
            }
        }
        val fraction = composeRule.onNodeWithTag(TAG_MATH_INLINE, useUnmergedTree = true).assertIsDisplayed()
        val reference = composeRule.onNodeWithTag("reference_line").fetchSemanticsNode().size.height
        assertTrue("行内分式应接近正文行高", fraction.fetchSemanticsNode().size.height <= reference * 1.15f)
        assertEquals(0, RichMediaSandboxEngine.renderCount)
    }

    @Test
    fun wideMatricesScrollIndependentlyInParagraphAndBlock() {
        val matrix = """\begin{bmatrix}12345&23456&34567&45678&56789&67890&78901\\98765&87654&76543&65432&54321&43210&32109\end{bmatrix}"""
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.EDITORIAL) {
                Box(Modifier.width(220.dp)) {
                    MarkdownView("行内 \$$matrix\$ 继续。\n\n\$\$$matrix\$\$")
                }
            }
        }
        val inline = composeRule.onNodeWithTag(TAG_MATH_INLINE, useUnmergedTree = true)
        val block = composeRule.onNodeWithTag(TAG_MATH_BLOCK)
        inline.performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        val axis = SemanticsProperties.HorizontalScrollAxisRange
        assertTrue(inline.fetchSemanticsNode().config[axis].value() > 0f)
        assertEquals(0f, block.fetchSemanticsNode().config[axis].value(), 0f)
        block.performTouchInput { swipeLeft() }
        composeRule.waitForIdle()
        assertTrue(block.fetchSemanticsNode().config[axis].value() > 0f)
        assertEquals(0, RichMediaSandboxEngine.renderCount)
    }

    @Test
    fun malformedFormulasKeepOriginalSource() {
        val inline = "原式 \$\\notARealCommand{z}\$"
        val block = """\frac{1}{"""
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.FLYME) {
                MarkdownView("$inline\n\n\$\$$block\$\$")
            }
        }
        composeRule.onNodeWithText(inline).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MATH_INLINE, useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithText(block).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_MATH_BLOCK).assertDoesNotExist()
        assertEquals(0, RichMediaSandboxEngine.renderCount)
    }

    @Test
    fun mermaidCopiesSourceIndependentlyOfFullscreen() {
        val source = "%% 注释\nflowchart TD\n  A[输入] --> B[结果]"
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                MarkdownView("```mermaid\n$source\n```")
            }
        }
        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodesWithTag(TAG_RICH_MEDIA_IMAGE).fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(0, RichMediaSandboxEngine.renderCount)
        composeRule.onNodeWithContentDescription("复制 Mermaid 源码").performTouchInput { click() }
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        assertEquals(source, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertDoesNotExist()
        composeRule.onNodeWithTag(TAG_RICH_MEDIA_EXPAND).performClick()
        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE).performClick()
    }

    @Test
    fun unsupportedMermaidCopiesFullSourceBeyondPreview() {
        val source = "pie\n" + "  \"分类\" : 1\n".repeat(10) + "  \"其他\" : 2"
        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.EDITORIAL) {
                MarkdownView("```mermaid\n$source\n```")
            }
        }
        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodesWithTag(TAG_RICH_MEDIA_FALLBACK).fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(0, RichMediaSandboxEngine.renderCount)
        composeRule.onNodeWithContentDescription("复制 Mermaid 源码").performTouchInput { click() }
        val clipboard = requireNotNull(context.getSystemService(ClipboardManager::class.java))
        assertEquals(source, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        composeRule.onNodeWithTag(TAG_RICH_MEDIA_EXPAND).assertDoesNotExist()
    }

    @Test
    fun closedSvgCardOpensAndClosesFullscreenDialogOnTap() {
        val svgSpec = RichMediaBlockSpec(
            kind = RichMediaKind.SVG,
            source = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#9d472c"/></svg>""",
            closed = true
        )

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                Box(modifier = Modifier.width(340.dp)) {
                    RichMediaBlockCard(spec = svgSpec)
                }
            }
        }

        composeRule.waitUntil(timeoutMillis = 15_000L) {
            composeRule.onAllNodesWithTag(TAG_RICH_MEDIA_IMAGE).fetchSemanticsNodes().isNotEmpty()
        }

        assertEquals(0, RichMediaSandboxEngine.renderCount)
        val drawing = composeRule.onNodeWithTag(TAG_RICH_MEDIA_IMAGE).assertIsDisplayed().captureToImage().asAndroidBitmap()
        assertEquals(android.graphics.Color.parseColor("#9d472c"), drawing.getPixel(drawing.width / 2, drawing.height / 2))
        composeRule.onNodeWithTag(TAG_RICH_MEDIA_EXPAND).performClick()
        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertIsDisplayed()

        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE).performClick()
        composeRule.waitUntil(timeoutMillis = 5_000L) {
            composeRule.onAllNodesWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).fetchSemanticsNodes().isEmpty()
        }
    }
}
