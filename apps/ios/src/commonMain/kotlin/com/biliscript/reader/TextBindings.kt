@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.reader

import com.biliscript.mobile.core.utf8IncompleteTail
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlin.io.encoding.Base64
import kotlin.uuid.Uuid

internal fun QuickJs.installText() {
    val binary = Base64.withPadding(Base64.PaddingOption.PRESENT_OPTIONAL)
    function("__winterBase64") { binary.encode((it.single() as UByteArray).asByteArray()) }
    function("__winterUnbase64") { binary.decode(it.single() as String).asUByteArray() }
    function("__winterUuid") { Uuid.random().toString() }
    function("__winterEncode") { (it[0] as String).encodeToByteArray().asUByteArray() }
    function("__winterDecode") { args ->
        val input = (args[0] as UByteArray).asByteArray()
        val pending = if (args[2] as Boolean) input.utf8IncompleteTail() else 0
        try {
            val text = input.decodeToString(0, input.size - pending, throwOnInvalidSequence = args[1] as Boolean)
            buildJsonArray { add(text); add(pending) }.toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }
}
