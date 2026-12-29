package com.biliscript.reader

import androidx.compose.runtime.RememberObserver
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import com.biliscript.mobile.richmedia.renderSvg
import com.biliscript.mobile.richmedia.sanitizeSvg
import com.biliscript.mobile.theme.FlymeDarkColors
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

class AppleSvgTest {
    @Test fun scalesNativePathsAndKeepsThemeAndExplicitPaint() {
        val svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20">
            <path d="M0 0H20V20H0Z" fill="currentColor"/>
            <circle cx="30" cy="10" r="8" fill="#237aca"/>
        </svg>"""
        val painter = assertNotNull(renderSvg(assertNotNull(sanitizeSvg(svg, FlymeDarkColors))))
        try {
            val image = ImageBitmap(120, 60)
            CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, Canvas(image), Size(120f, 60f)) {
                with(painter) { draw(size) }
            }
            val pixels = image.toPixelMap()
            assertEquals(FlymeDarkColors.textPrimary.toArgb(), pixels[30, 30].toArgb())
            assertEquals(0xff237aca.toInt(), pixels[90, 30].toArgb())
        } finally {
            (painter as? RememberObserver)?.onForgotten()
        }
    }
}
