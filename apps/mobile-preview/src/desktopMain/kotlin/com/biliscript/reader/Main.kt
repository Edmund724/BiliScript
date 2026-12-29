package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.*
import com.biliscript.mobile.chat.StreamBoundaries
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.awt.Dimension
import java.awt.GraphicsEnvironment
import java.awt.Toolkit
import java.awt.datatransfer.StringSelection
import java.io.File
import java.text.BreakIterator
import java.util.Locale
import javax.imageio.ImageIO
import kotlinx.coroutines.delay

internal fun loadLogo() = ImageIO.read(File("sample/logo.png")).toComposeImageBitmap()

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
@Composable
internal fun DesktopContent(
    reader: Reader,
    mode: ReaderThemeMode = ReaderThemeMode.SYSTEM,
    palette: ReaderPalette = ReaderPalette.FLYME,
    fontSizeScale: Int = ReaderFontScale.DEFAULT,
    copy: (String) -> Unit = { Toolkit.getDefaultToolkit().systemClipboard.setContents(StringSelection(it), null) }
) {
    val font = remember {
        val installed = GraphicsEnvironment.getLocalGraphicsEnvironment().getAvailableFontFamilyNames(Locale.ENGLISH).toSet()
        listOf("Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC")
            .firstOrNull { it in installed }?.let { FontFamily(it) } ?: FontFamily.SansSerif
    }
    ReaderApp(reader, mode, palette, fontSizeScale, font,
        copy = copy, boundaries = {
            val graphemes = BreakIterator.getCharacterInstance(Locale.ROOT)
            StreamBoundaries { text, offset ->
                graphemes.setText(text)
                graphemes.following(offset).takeUnless { it == BreakIterator.DONE } ?: text.length
            }
        })
}

fun main() {
    DesktopSession { delay(45) }.use { session ->
        application(exitProcessOnExit = false) {
            Window(onCloseRequest = { session.reader.stop(); exitApplication() },
                title = "BiliScript · 双语字幕样本",
                icon = remember { BitmapPainter(loadLogo()) },
                state = rememberWindowState(width = 1120.dp,height = 760.dp)) {
                window.minimumSize = Dimension(320,480)
                DesktopContent(session.reader)
            }
        }
    }
}
