package com.biliscript.reader

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import kotlin.test.*

class AppleTextTest {
    @OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
    @Test
    fun splitFourByteCharacterKeepsTheFollowingGraphemeOffsets() = runBlocking {
        newSingleThreadContext("BiliScript-AppleTextTest").use { thread ->
            withContext(thread) {
                val js = createJsRuntime(thread)
                try {
                    js.installText()
                    installAppleBindings(js)
                    val result = checkNotNull(js.evaluate("""
                        (() => {
                            const bytes = __winterEncode("A\u0000\u{1f4da}\u{20bb7}e\u0301Z");
                            const [prefix, pending] = JSON.parse(__winterDecode(bytes.slice(0, 4), true, true));
                            const [suffix] = JSON.parse(__winterDecode(bytes.slice(4 - pending), true, false));
                            const text = prefix + suffix;
                            const ends = JSON.parse(__winterSegments(text, "zh", "grapheme"));
                            return JSON.stringify({text, pending, ends:ends.filter((_, i) => i % 2 === 0)});
                        })()
                    """, "apple-text.js")).asObject()
                    assertEquals("A\u0000📚𠮷e\u0301Z", result.string("text"))
                    assertEquals(2, result.getValue("pending").jsonPrimitive.int)
                    assertEquals(listOf(1, 2, 4, 6, 8, 9), result.getValue("ends").jsonArray.map { it.jsonPrimitive.int })
                } finally {
                    js.close()
                }
            }
        }
    }
}
