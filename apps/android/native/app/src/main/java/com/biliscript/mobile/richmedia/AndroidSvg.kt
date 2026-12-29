package com.biliscript.mobile.richmedia

import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.nativeCanvas
import com.caverock.androidsvg.SVG
import kotlin.math.ceil

internal fun renderSvg(document: SvgDocument): SvgPainter {
    val size = document.size
    val picture = SVG.getFromString(document.xml).renderToPicture(
        ceil(size.width).toInt(),
        ceil(size.height).toInt()
    )
    return object : SvgPainter(size) {
        override fun drawVector(canvas: Canvas) {
            canvas.nativeCanvas.drawPicture(picture)
        }
    }
}
