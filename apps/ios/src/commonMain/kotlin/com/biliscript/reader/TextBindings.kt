@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid

// WorkerTextDecoder 会把本块末尾未完成的 UTF-8 序列拼到下一块，并自行处理 BOM。
private fun ByteArray.incompleteTail(): Int {
    if (isEmpty()) return 0
    var i = lastIndex
    while (i >= 0 && size - i <= 3 && this[i].toInt() and 0xc0 == 0x80) i--
    if (i < 0) return 0
    val lead = this[i].toInt() and 0xff
    val width = when (lead) {
        in 0xc2..0xdf -> 2
        in 0xe0..0xef -> 3
        in 0xf0..0xf4 -> 4
        else -> return 0
    }
    if (size - i >= width) return 0
    if (i != lastIndex) {
        val second = this[i+1].toInt() and 0xff
        if ((lead == 0xe0 && second < 0xa0) || (lead == 0xed && second >= 0xa0) ||
            (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second >= 0x90)) return 0
    }
    return size - i
}

internal fun QuickJs.installText() {
    val binary = Base64.withPadding(Base64.PaddingOption.PRESENT_OPTIONAL)
    function("__winterBase64") { binary.encode((it.single() as UByteArray).asByteArray()) }
    function("__winterUnbase64") { binary.decode(it.single() as String).asUByteArray() }
    function("__winterUuid") { Uuid.random().toString() }
    function("__winterEncode") { (it[0] as String).encodeToByteArray().asUByteArray() }
    function("__winterDecode") { args ->
        val input = (args[0] as UByteArray).asByteArray()
        val pending = if (args[2] as Boolean) input.incompleteTail() else 0
        try {
            val text = input.decodeToString(0,input.size - pending,throwOnInvalidSequence = args[1] as Boolean)
            buildJsonArray { add(text); add(pending) }.toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }
}
