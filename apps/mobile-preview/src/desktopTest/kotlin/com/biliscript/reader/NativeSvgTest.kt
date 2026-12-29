package com.biliscript.reader

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.richmedia.rememberSvgPainter
import com.biliscript.mobile.richmedia.sanitizeSvg
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.FlymeDarkColors
import com.biliscript.mobile.theme.FlymeLightColors
import com.biliscript.mobile.theme.ReaderThemeMode
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class NativeSvgTest {
    private val rect = """<rect width="40" height="30" fill="currentColor"/>"""
    private fun svg(content: String) = """<svg viewBox="0 0 80 30">$content</svg>"""
    private fun parse(source: String) = sanitizeSvg(source, FlymeLightColors)

    @Test fun nativeDrawingTracksThemeAndSizeWithoutChangingExplicitPaint() =
        runDesktopComposeUiTest(width = 350, height = 200) {
            val source = svg("""$rect<path d="M40 0h40v30H40Z" fill="#125699"/>""")
            var mode by mutableStateOf(ReaderThemeMode.LIGHT)
            var scale by mutableStateOf(1)
            setContent {
                SampleTheme(mode) {
                    Image(
                        painter = checkNotNull(rememberSvgPainter(source)),
                        contentDescription = "示例图",
                        modifier = Modifier.size((80 * scale).dp, (30 * scale).dp)
                    )
                }
            }
            val image = onNodeWithContentDescription("示例图")
            val light = image.captureToImage().toPixelMap()
            assertEquals(FlymeLightColors.textPrimary.toArgb(), light[20, 15].toArgb())
            assertEquals(0xff125699.toInt(), light[60, 15].toArgb())
            runOnIdle {
                mode = ReaderThemeMode.DARK
                scale = 3
            }
            val dark = image.captureToImage().toPixelMap()
            assertEquals(FlymeDarkColors.textPrimary.toArgb(), dark[60, 45].toArgb())
            assertEquals(0xff125699.toInt(), dark[180, 45].toArgb())
        }

    @Test fun inheritedPaintAppliesToChildrenWithoutOverridingThemeVariables() =
        runDesktopComposeUiTest(width = 100, height = 50) {
            val source = svg("""<g color="#126600">$rect<circle cx="60" cy="15" r="14" fill="var(--primary)"/></g>""")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    Image(checkNotNull(rememberSvgPainter(source)), "继承颜色", Modifier.size(80.dp, 30.dp))
                }
            }
            val pixels = onNodeWithContentDescription("继承颜色").captureToImage().toPixelMap()
            assertEquals(0xff126600.toInt(), pixels[20, 15].toArgb())
            assertEquals(FlymeLightColors.accent.toArgb(), pixels[60, 15].toArgb())
        }

    @Test fun keepsTextAndLocalGradientWithValidatedDimensions() {
        val source = """<svg width='120px' height='40' xmlns='http://www.w3.org/2000/svg'>
            <defs><linearGradient id='shade'><stop offset='0%' stop-color='var(--primary)'/>
            <stop offset='100%' stop-color='#345'/></linearGradient></defs>
            <g transform='translate(1 0)'><rect width='90' height='32' fill='url(#shade)'/>
            <text x='5' y='8'><tspan dy='10'>例子 &amp; 说明</tspan></text></g>
        </svg>"""
        val doc = checkNotNull(parse(source))
        assertEquals(Size(120f, 40f), doc.size)
        assertTrue(doc.xml.contains("url(#shade)"))
        assertTrue(doc.xml.contains("例子 &amp; 说明"))
        assertFalse(doc.xml.contains("var("))
    }

    @Test fun rejectsActiveContentBeforeAnyNativeParser() {
        assertNull(parse(svg("""$rect<script>alert(1)</script>""")))
        assertNull(parse(svg("""<rect width="4" height="5" onload="alert(1)"/>""")))
        assertNull(parse(svg("""<foreignObject><div>正文</div></foreignObject>""")))
        assertNull(parse(svg("""<image href="https://example.org/a"/>""")))
        assertNull(parse(svg("""$rect<style>@import url(https://example.org/)</style>""")))
        assertNull(parse(svg("""<circle r="5" style="fill:url(https://example.org/x)"/>""")))
        assertNull(parse(svg("""<circle r="5" fill="url(https://example.org/x)"/>""")))
        assertNull(parse(svg("""<circle r="5" fill="u&#114;l(#id)"/>""")))
        assertNull(parse("""<!DOCTYPE svg [<!ENTITY e "x">]>${svg(rect)}"""))
        assertNull(parse(svg("<text>&e;</text>")))
    }

    @Test fun rejectsIncompleteSyntaxAndBoundsBeforeAnyNativeParser() {
        assertNull(parse(svg("<g>$rect")))
        assertNull(parse(svg(rect) + svg(rect)))
        assertNull(parse(svg("""<rect width="1" width="2" height="8"/>""")))
        assertNull(parse(svg("""<path d="M0 0L3"/>""")))
        assertNull(parse(svg("""<circle r="3" fill="url(#missing)"/>""")))
        assertNull(parse(svg(rect).replace("80 30", "1e309 30")))
        assertNull(parse(svg(rect).replace("80 30", "80 0")))
        assertNull(parse(svg(rect).replace("80 30", "1e-45 30")))
        assertNull(parse(svg("""<path d="M1 0 L20,,10"/>""")))
        assertNull(parse(svg("""<rect width="4px%" height="18"/>""")))
        assertNull(parse(svg("""<rect x="10%px" width="8" height="8"/>""")))
        assertNull(parse("""<svg width="1e-40" height="100000">$rect</svg>"""))
        assertNull(parse(svg("<g>".repeat(40) + rect + "</g>".repeat(40))))
        assertNull(parse(svg(rect.repeat(2001))))
        assertNull(parse(svg("<text>" + "x".repeat(131072) + "</text>")))
    }
}
