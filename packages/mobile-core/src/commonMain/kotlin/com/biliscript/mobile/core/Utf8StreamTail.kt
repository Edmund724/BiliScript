package com.biliscript.mobile.core

// WorkerTextDecoder 会把本块末尾未完成的 UTF-8 序列拼到下一块，并自行处理 BOM。
internal fun ByteArray.utf8IncompleteTail(): Int {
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
        val second = this[i + 1].toInt() and 0xff
        if ((lead == 0xe0 && second < 0xa0) || (lead == 0xed && second >= 0xa0) ||
            (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second >= 0x90)
        ) {
            return 0
        }
    }
    return size - i
}
