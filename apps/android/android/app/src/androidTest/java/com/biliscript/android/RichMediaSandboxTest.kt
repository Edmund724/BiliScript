package com.biliscript.android

import android.net.Uri
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.richmedia.RichMediaBlockCard
import com.biliscript.android.ui.richmedia.RichMediaBlockSpec
import com.biliscript.android.ui.richmedia.RichMediaKind
import com.biliscript.android.ui.richmedia.RichMediaSandboxEngine
import com.biliscript.android.ui.richmedia.RichMediaSegment
import com.biliscript.android.ui.richmedia.RichMediaUrlPolicy
import com.biliscript.android.ui.richmedia.TAG_FULLSCREEN_RICH_MEDIA_CLOSE
import com.biliscript.android.ui.richmedia.TAG_FULLSCREEN_RICH_MEDIA_DIALOG
import com.biliscript.android.ui.richmedia.TAG_RICH_MEDIA_EXPAND
import com.biliscript.android.ui.richmedia.TAG_RICH_MEDIA_IMAGE
import com.biliscript.android.ui.richmedia.TAG_RICH_MEDIA_SKELETON
import com.biliscript.android.ui.richmedia.hasComplexInlineMath
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.richmedia.splitRichMediaSegments
import com.biliscript.android.ui.richmedia.toRichMediaThemeSnapshot
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.EditorialLightColors
import com.biliscript.android.ui.theme.FlymeDarkColors
import com.biliscript.android.ui.theme.FlymeLightColors
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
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
    fun sandboxEngineRendersMathMermaidSanitizedSvgAndHandlesCacheAndThemeInvalidation() = runBlocking {
        val flymeLight = FlymeLightColors.toRichMediaThemeSnapshot(fontScale = 1.0f)
        val flymeDark = FlymeDarkColors.toRichMediaThemeSnapshot(fontScale = 1.0f)
        val editorialLight = EditorialLightColors.toRichMediaThemeSnapshot(fontScale = 1.0f)
        val flymeLargeFont = FlymeLightColors.toRichMediaThemeSnapshot(fontScale = 1.2f)

        val mathSpec = RichMediaBlockSpec(
            kind = RichMediaKind.MATH,
            source = """E = mc^2 + \frac{a}{b}""",
            closed = true
        )
        val mathFirst = RichMediaSandboxEngine.renderSnapshot(context, mathSpec, 720, flymeLight).getOrThrow()
        assertTrue(mathFirst.width > 0)
        assertTrue(mathFirst.height > 0)
        assertEquals(1, RichMediaSandboxEngine.renderCount)
        assertEquals(0, RichMediaSandboxEngine.cacheHitCount)

        val mathSecond = RichMediaSandboxEngine.renderSnapshot(context, mathSpec, 720, flymeLight).getOrThrow()
        assertSame(mathFirst, mathSecond)
        assertEquals(1, RichMediaSandboxEngine.renderCount)
        assertEquals(1, RichMediaSandboxEngine.cacheHitCount)

        val keyFlymeLight = RichMediaSandboxEngine.cache.buildCacheKey(mathSpec, 720, flymeLight)
        val keyFlymeDark = RichMediaSandboxEngine.cache.buildCacheKey(mathSpec, 720, flymeDark)
        val keyEditorialLight = RichMediaSandboxEngine.cache.buildCacheKey(mathSpec, 720, editorialLight)
        val keyLargeFont = RichMediaSandboxEngine.cache.buildCacheKey(mathSpec, 720, flymeLargeFont)
        assertNotEquals(keyFlymeLight, keyFlymeDark)
        assertNotEquals(keyFlymeLight, keyEditorialLight)
        assertNotEquals(keyFlymeLight, keyLargeFont)

        val mathDark = RichMediaSandboxEngine.renderSnapshot(context, mathSpec, 720, flymeDark).getOrThrow()
        assertTrue(mathDark.width > 0 && mathDark.height > 0)
        assertEquals(2, RichMediaSandboxEngine.renderCount)

        val mathEditorial = RichMediaSandboxEngine.renderSnapshot(context, mathSpec, 720, editorialLight).getOrThrow()
        assertTrue(mathEditorial.width > 0 && mathEditorial.height > 0)
        assertEquals(3, RichMediaSandboxEngine.renderCount)

        val mathLarge = RichMediaSandboxEngine.renderSnapshot(context, mathSpec, 720, flymeLargeFont).getOrThrow()
        assertTrue(mathLarge.width > 0 && mathLarge.height > 0)
        assertEquals(4, RichMediaSandboxEngine.renderCount)

        val mermaidSpec = RichMediaBlockSpec(
            kind = RichMediaKind.MERMAID,
            source = "flowchart TD\n  A[输入视频] --> B[解析字幕]\n  B --> C[生成概览]",
            closed = true
        )
        val mermaidBmp = RichMediaSandboxEngine.renderSnapshot(context, mermaidSpec, 720, flymeLight).getOrThrow()
        assertTrue(mermaidBmp.width > 0)
        assertTrue(mermaidBmp.height > 0)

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
        val sample = "成本 \$100 与 \$3.50 不受影响，能量 \$E = mc^2\$ 且 \$\\alpha + \\beta \\le \\gamma\$，另含 \\\$50 转义。"
        val annotated = parseInlineMathToAnnotatedString(
            text = sample,
            baseColor = Color(0xFF14171C),
            accentColor = Color(0xFF006CD8)
        )

        assertFalse(annotated.text.contains("\n"))
        assertTrue(annotated.text.contains("$100"))
        assertTrue(annotated.text.contains("$3.50"))
        assertTrue(annotated.text.contains("$50"))
        assertTrue(annotated.text.contains("E = mc2"))
        assertTrue(annotated.text.contains("α + β ≤ γ"))

        val hasSuperscript = annotated.spanStyles.any { it.item.baselineShift == BaselineShift.Superscript }
        val hasItalicVariable = annotated.spanStyles.any { it.item.fontStyle == FontStyle.Italic }
        assertTrue(hasSuperscript)
        assertTrue(hasItalicVariable)

        assertFalse(hasComplexInlineMath("E = mc^2"))
        assertTrue(hasComplexInlineMath("""\begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix}"""))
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
    }

    @Test
    fun unclosedBlockRendersNativeSkeletonWithoutInvokingWebView() {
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
        assertEquals(0, RichMediaSandboxEngine.renderCount)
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

        composeRule.onNodeWithTag(TAG_RICH_MEDIA_IMAGE).assertIsDisplayed()
        composeRule.onNodeWithTag(TAG_RICH_MEDIA_EXPAND).performClick()
        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).assertIsDisplayed()

        composeRule.onNodeWithTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE).performClick()
        composeRule.waitUntil(timeoutMillis = 5_000L) {
            composeRule.onAllNodesWithTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG).fetchSemanticsNodes().isEmpty()
        }
    }
}
