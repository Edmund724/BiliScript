package com.biliscript.reader

import com.biliscript.mobile.markdown.StreamingMarkdownParser
import com.biliscript.mobile.markdown.parseMarkdownBlocks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class StreamingMarkdownTest {
    @Test fun keepsCompletedBlocksWhileTheNextLineGrows() {
        val parser = StreamingMarkdownParser()
        val list = "- 问题\r\n- 回答\r\n\r\n"
        val code = list + "~~~kotlin\nval n = 42\n~~~\n"
        val formula = code + "\$\$x^2\$\$\n"
        val diagram = formula + "~~~mermaid\ngraph TD\nA-->B\n~~~\n"
        val widget = diagram + "~~~biliscript-cards\n[]\n~~~\n"
        val first = parser.parse(list).single()
        val second = parser.parse(code).last()
        val third = parser.parse(formula).last()
        val fourth = parser.parse(diagram).last()
        val fifth = parser.parse(widget).last()
        val growing = parser.parse(widget + "最")
        val latest = parser.parse(widget + "最后")
        val finished = parser.parse(widget + "最后一段", isStreaming = false)
        assertSame(growing.frozen, latest.frozen)
        assertSame(latest.frozen, finished.frozen)
        assertSame(first, latest[0])
        assertSame(second, latest[1])
        assertSame(third, latest[2])
        assertSame(fourth, latest[3])
        assertSame(fifth, latest[4])
        assertEquals(parseMarkdownBlocks(widget + "最", true), growing)
        assertEquals(parseMarkdownBlocks(widget + "最后", true), latest)
        assertEquals(parseMarkdownBlocks(widget + "最后一段"), finished)
    }

    @Test fun freezesTheWholeLineWhenTextFollowsDisplayMath() {
        val parser = StreamingMarkdownParser()
        val line = "前 \$\$x\$\$ 后\n"
        val row = parser.parse(line)
        val next = parser.parse(line + "正")
        val latest = parser.parse(line + "正文")
        val stopped = parser.parse(line + "正文", isStreaming = false)
        assertSame(row[1], next[1])
        assertSame(row[1], latest[1])
        assertSame(row[2], latest[2])
        assertSame(row[1], stopped[1])
        assertEquals(parseMarkdownBlocks(line + "正文", true), latest)
        assertEquals(parseMarkdownBlocks(line + "正文"), stopped)
    }

    @Test fun keepsAmbiguousTablesAndUnfinishedMathEditableUntilStop() {
        val parser = StreamingMarkdownParser()
        val header = "正文\n甲 | 乙\n---|--"
        val rollback = header + "字"
        val quote = rollback + "\n\n> ~~~latex\n> 未完成\n\n"
        val inline = quote + "正文\n行内 \$\$未闭合\n接着写\n\n"
        val partial = inline + "\$\$\nx^2\n\n- 后文"
        assertEquals(parseMarkdownBlocks(header, true), parser.parse(header))
        assertEquals(parseMarkdownBlocks(rollback, true), parser.parse(rollback))
        assertEquals(parseMarkdownBlocks(quote, true), parser.parse(quote))
        assertEquals(parseMarkdownBlocks(inline, true), parser.parse(inline))
        assertEquals(parseMarkdownBlocks(partial, true), parser.parse(partial))
        assertEquals(parseMarkdownBlocks(partial), parser.parse(partial, isStreaming = false))
        val retry = "正文\n\n~~~svg\n<svg>"
        assertEquals(parseMarkdownBlocks(retry, true), parser.parse(retry))
        assertEquals(parseMarkdownBlocks(retry), parser.parse(retry, isStreaming = false))
    }
}
