package com.biliscript.android.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import com.biliscript.android.ReaderApplication
import com.biliscript.android.ReadingFontStore

@Composable
internal fun readingFontStore(): ReadingFontStore =
    (LocalContext.current.applicationContext as ReaderApplication).readingFont

@Composable
internal fun AnnotatedString.readingBody(): AnnotatedString {
    val family = readingFontStore().activeFamily ?: return this
    return remember(this, family) { withReadingFont(family) }
}

internal fun AnnotatedString.withReadingFont(family: FontFamily): AnnotatedString {
    val original = this
    val excluded = spanStyles.filter { it.item.fontFamily != null }.sortedBy { it.start }
    val style = SpanStyle(fontFamily = family)
    return buildAnnotatedString {
        append(original)
        var offset = 0
        var protectedIndex = 0
        var start = -1
        while (offset < length) {
            val span = excluded.getOrNull(protectedIndex)
            if (span != null && span.start <= offset) {
                if (start >= 0) addStyle(style, start, offset)
                start = -1
                offset = maxOf(offset, span.end)
                protectedIndex++
                continue
            }
            val codePoint = original.text.codePointAt(offset)
            if (isReadingCharacter(codePoint)) {
                if (start < 0) start = offset
            } else if (start >= 0) {
                addStyle(style, start, offset)
                start = -1
            }
            offset += Character.charCount(codePoint)
        }
        if (start >= 0) addStyle(style, start, length)
    }
}

private fun isReadingCharacter(codePoint: Int): Boolean = when (codePoint) {
    in 0x2E80..0x303F, in 0x31C0..0x31EF, in 0x3400..0x9FFF, in 0xF900..0xFAFF,
    in 0xFE10..0xFE1F, in 0xFE30..0xFE4F, in 0x20000..0x323AF,
    in 0xFF01..0xFF0F, in 0xFF1A..0xFF20, in 0xFF3B..0xFF40, in 0xFF5B..0xFF60,
    0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026 -> true
    else -> false
}
