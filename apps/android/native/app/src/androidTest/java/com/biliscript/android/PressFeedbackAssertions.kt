package com.biliscript.android

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals

internal fun SemanticsNodeInteraction.assertPressTintAndCancel(x: Float, y: Float) {
    fun sample() = captureToImage().asAndroidBitmap().run {
        getPixel((width * x).toInt(), (height * y).toInt())
    }
    val idle = sample()
    performTouchInput { down(center) }
    val pressed = sample()
    performTouchInput { cancel() }
    assertNotEquals(idle, pressed)
    assertEquals(idle, sample())
}
