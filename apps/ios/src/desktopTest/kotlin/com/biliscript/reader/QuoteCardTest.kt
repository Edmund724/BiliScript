package com.biliscript.reader

import com.biliscript.mobile.reader.*
import com.biliscript.mobile.theme.ReaderPalette
import org.junit.Assert.*
import org.junit.Test

class QuoteCardTest {
    private val cues = listOf(
        Cue(12.25, 21.8, "  第一条  "),
        Cue(22.0, 25.0, " "),
        Cue(120.0, 132.4, "第三条")
    )

    private fun card(vararg indices: Int) = buildQuoteCard(
        "测试视频", "作者", ReaderPalette.FLYME, false, indices.toList(), cues, Cue::end
    )

    @Test fun selectionPreviewUsesVisibleCuesAndSingleCardsOnlyShowTheStartTime() {
        val single = checkNotNull(card(0))
        assertEquals("0:12", single.spec.timestampLabel)
        assertEquals(12.25, single.startSec, 0.0)
        val selected = checkNotNull(card(2, 2, 1, 0, 5))
        assertEquals("0:12 - 2:12", selected.spec.timestampLabel)
        assertEquals(listOf("第一条", "第三条"), selected.spec.lines)
        assertNull(card())
        assertNull(card(1))
        assertNull(card(-1, 9))
        val translated = Transcript("zh", cues).translated("en", listOf("first", "", "third"))
        val quote = buildQuoteCard(
            "测试视频", "作者", ReaderPalette.EDITORIAL, true, listOf(2, 0), translated.cues, Cue::end
        )
        assertEquals(listOf("first", "third"), checkNotNull(quote).spec.lines)
    }

    @Test fun exportNamesPreserveDatesExtensionsAndUnicodeUnderBothLimits() {
        val name = quoteCardFileName("标题 / 示例", "2026-03-18", 12.25, true, "2026-12-25")
        assertEquals("2026-03-18-标题 _ 示例-quote-0-12.png", name)
        assertEquals("2026-12-25-标题-quote.png", quoteCardFileName("标题", "", null, true, "2026-12-25"))
        assertEquals("标题-quote.png", quoteCardFileName("标题", "2026-03-01", null, false, "2026-12-25"))
        val title = "长标题🧭".repeat(75)
        val png = quoteCardFileName(title, "", 12.25, true, "2026-12-25")
        assertTrue(png.endsWith(".png"))
        assertTrue(png.length <= 120)
        assertTrue(png.encodeToByteArray(throwOnInvalidSequence = true).size <= 240)
        val srt = sanitizeExportFileName("../$title.zh-CN.srt", "subtitle.srt")
        assertFalse('/' in srt)
        assertTrue(srt.endsWith(".zh-CN.srt"))
        assertTrue(srt.length <= 120)
        assertTrue(srt.encodeToByteArray(throwOnInvalidSequence = true).size <= 240)
    }
}
