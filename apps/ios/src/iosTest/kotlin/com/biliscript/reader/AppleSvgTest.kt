package com.biliscript.reader

import androidx.compose.runtime.RememberObserver
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.asComposeCanvas
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import com.biliscript.mobile.richmedia.renderSvg
import com.biliscript.mobile.richmedia.sanitizeSvg
import com.biliscript.mobile.theme.FlymeDarkColors
import org.jetbrains.skia.Bitmap
import org.jetbrains.skia.Canvas
import org.jetbrains.skia.impl.use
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
            // 独立的 Kotlin/Native 测试进程没有 UIKit 宿主注册的 Compose 图形后端。
            Bitmap().use { image ->
                check(image.allocN32Pixels(120, 60))
                Canvas(image).use { canvas ->
                    CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, canvas.asComposeCanvas(), Size(120f, 60f)) {
                        with(painter) { draw(size) }
                    }
                }
                assertEquals(FlymeDarkColors.textPrimary.toArgb(), image.getColor(30, 30))
                assertEquals(0xff237aca.toInt(), image.getColor(90, 30))
            }
        } finally {
            (painter as? RememberObserver)?.onForgotten()
        }
    }
}
