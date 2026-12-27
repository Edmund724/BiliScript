package com.biliscript.reader

import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import java.io.File
import java.net.URI
import java.text.BreakIterator
import java.util.Locale
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*

fun asset(name: String) = File("sample",name).readText()

internal class DesktopSession(
    nextFrame: suspend (Int) -> Unit,
    assets: (String) -> String
) : AutoCloseable {
    constructor(nextFrame: suspend (Int) -> Unit) : this(nextFrame, ::asset)
    private val dispatcher = Executors.newSingleThreadExecutor { job ->
        Thread(job, "BiliScript-QuickJS").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    val replay = Replay(assets, nextFrame)
    val reader = CoreReader(dispatcher, replay, ::installPlatform)
    override fun close() {
        try {
            runBlocking { reader.close() }
        } finally {
            dispatcher.close()
        }
    }
}

internal fun installPlatform(js: QuickJs) {
    js.function("__winterSegments") { args ->
        val text = args[0] as String
        val locale = Locale.forLanguageTag(args[1] as String)
        val iterator = when (args[2]) {
            "word" -> BreakIterator.getWordInstance(locale)
            "sentence" -> BreakIterator.getSentenceInstance(locale)
            else -> BreakIterator.getCharacterInstance(locale)
        }
        iterator.setText(text)
        buildJsonArray {
            var previous = 0
            var end = iterator.next()
            while (end != BreakIterator.DONE) {
                add(end)
                add(text.substring(previous,end).any(Char::isLetterOrDigit))
                previous = end
                end = iterator.next()
            }
        }.toString()
    }
    js.function("__winterUrl") { args ->
        val url = args[0] as String
        val base = args[1] as String
        val uri = runCatching { if (base.isBlank()) URI(url) else URI(base).resolve(url) }.getOrNull()
        if (uri?.host == null) null else buildJsonObject {
            val port = if (uri.scheme == "https") 443 else 80
            put("protocol",uri.scheme + ":")
            put("hostname",uri.host)
            put("port",if (uri.port < 0 || uri.port == port) "" else uri.port.toString())
            put("username",uri.rawUserInfo.orEmpty().substringBefore(':'))
            put("password",uri.rawUserInfo.orEmpty().substringAfter(':',""))
            put("pathname",uri.rawPath.ifBlank { "/" })
            put("search",uri.rawQuery?.let { "?" + it }.orEmpty())
            put("hash",uri.rawFragment?.let { "#" + it }.orEmpty())
        }.toString()
    }
}
