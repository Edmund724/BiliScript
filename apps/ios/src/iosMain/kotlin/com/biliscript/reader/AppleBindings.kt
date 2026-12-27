@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import com.biliscript.mobile.chat.StreamBoundaries
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import kotlinx.cinterop.*
import kotlinx.serialization.json.*
import platform.Foundation.*
import platform.NaturalLanguage.NLTokenizer
import platform.NaturalLanguage.NLTokenUnit
import platform.posix.memcpy

internal fun sampleBytes(name: String): ByteArray {
    val path = NSBundle.mainBundle.pathForResource(name, ofType = null, inDirectory = "sample")
    val data = path?.let { NSFileManager.defaultManager.contentsAtPath(it) }
    check(data != null && data.length in 1uL..Int.MAX_VALUE.toULong()) { "缺少应用资源或内容为空：$name" }
    return ByteArray(data.length.toInt()).also { bytes ->
        bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
    }
}

private fun urlParts(input: String, base: String): String? {
    val parent = if (base.isBlank()) null else NSURL.URLWithString(base) ?: return null
    val url = NSURL.URLWithString(input, relativeToURL = parent)?.absoluteURL ?: return null
    val parts = NSURLComponents.componentsWithURL(url, resolvingAgainstBaseURL = true) ?: return null
    val scheme = parts.scheme?.lowercase() ?: return null
    val host = parts.host?.lowercase() ?: return null
    if (scheme != "https" && scheme != "http") return null
    val defaultPort = if (scheme == "https") 443 else 80
    val port = parts.port?.intValue?.takeIf { it != defaultPort }
    return buildJsonObject {
        put("protocol", "$scheme:")
        put("hostname", host)
        put("port", port?.toString().orEmpty())
        put("username", parts.percentEncodedUser.orEmpty())
        put("password", parts.percentEncodedPassword.orEmpty())
        put("pathname", parts.percentEncodedPath.orEmpty().ifEmpty { "/" })
        put("search", parts.percentEncodedQuery?.let { "?$it" }.orEmpty())
        put("hash", parts.percentEncodedFragment?.let { "#$it" }.orEmpty())
    }.toString()
}

@OptIn(BetaInteropApi::class)
private fun segments(text: String, locale: String, granularity: String): String = buildJsonArray {
    val range = NSMakeRange(0u, text.length.toULong())
    // NSRange 和 JS String.slice 都用 UTF-16 偏移。分词器跳过的空格和标点也要保留。
    var cursor = 0
    fun endAt(end: Int, word: Boolean) {
        if (end <= cursor) return
        add(end)
        add(word)
        cursor = end
    }
    if (granularity == "grapheme") {
        NSString.create(string = text).enumerateSubstringsInRange(range, NSStringEnumerationByComposedCharacterSequences) {
            _, part, _, _ -> part.useContents { endAt((location + length).toInt(), false) }
        }
    } else {
        val words = granularity == "word"
        val tokenizer = NLTokenizer(if (words) NLTokenUnit.NLTokenUnitWord else NLTokenUnit.NLTokenUnitSentence)
        tokenizer.string = text
        tokenizer.setLanguage(locale.substringBefore('-'))
        tokenizer.enumerateTokensInRange(range) { token, _, _ ->
            token.useContents {
                endAt(location.toInt(), false)
                endAt((location + length).toInt(), words)
            }
        }
    }
    endAt(text.length, false)
}.toString()

@OptIn(BetaInteropApi::class)
internal fun appleStreamBoundaries() = StreamBoundaries { text, offset ->
    NSString.create(string = text).rangeOfComposedCharacterSequenceAtIndex(offset.toULong())
        .useContents { (location + length).toInt() }
}

internal fun installAppleBindings(js: QuickJs) {
    js.function("__winterUrl") { urlParts(it[0] as String, it[1] as String) }
    js.function("__winterSegments") { segments(it[0] as String, it[1] as String, it[2] as String) }
}
