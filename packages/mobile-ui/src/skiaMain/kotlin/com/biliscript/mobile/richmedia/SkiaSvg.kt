package com.biliscript.mobile.richmedia

import androidx.compose.runtime.RememberObserver
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.nativeCanvas
import org.jetbrains.skia.Data
import org.jetbrains.skia.Picture
import org.jetbrains.skia.PictureRecorder
import org.jetbrains.skia.impl.use
import org.jetbrains.skia.svg.SVGDOM

internal fun renderSvg(document: SvgDocument): SvgPainter? {
    val size = document.size
    val picture = Data.makeFromBytes(document.xml.encodeToByteArray()).use { data ->
        SVGDOM(data).use { svg ->
            svg.setContainerSize(size.width, size.height)
            PictureRecorder().use { recorder ->
                svg.render(recorder.beginRecording(0f, 0f, size.width, size.height))
                recorder.finishRecordingAsPicture()
            }
        }
    }
    if (picture.approximateOpCount == 0) {
        picture.close()
        return null
    }
    return SkiaSvgPainter(size, picture)
}

private class SkiaSvgPainter(size: Size, private val picture: Picture) : SvgPainter(size), RememberObserver {
    override fun drawVector(canvas: Canvas) {
        canvas.nativeCanvas.drawPicture(picture)
    }

    override fun onRemembered() = Unit
    override fun onAbandoned() = picture.close()
    override fun onForgotten() = picture.close()
}
