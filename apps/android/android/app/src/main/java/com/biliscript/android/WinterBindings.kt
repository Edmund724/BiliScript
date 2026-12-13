@file:OptIn(ExperimentalUnsignedTypes::class)

package com.biliscript.android

import android.icu.text.BreakIterator
import android.os.SystemClock
import android.util.Base64
import com.dokar.quickjs.QuickJs
import com.dokar.quickjs.binding.function
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

// Android ICU can consume an incomplete sequence before returning UNDERFLOW.
private fun ByteArray.utf8Tail(): Int {
    var start = lastIndex
    while (start >= 0 && size - start <= 4 && (this[start].toInt() and 0xc0) == 0x80) start--
    if (start < 0) return 0
    val width = when (this[start].toInt() and 0xff) {
        in 0xc2..0xdf -> 2
        in 0xe0..0xef -> 3
        in 0xf0..0xf4 -> 4
        else -> return 0
    }
    return if (size - start < width) size - start else 0
}

internal fun QuickJs.installWinterBindings() {
    val random = SecureRandom()
    function("__winterNow") { SystemClock.elapsedRealtimeNanos() / 1e6 }
    function("__winterEncode") { (it[0] as String).toByteArray().asUByteArray() }
    function("__winterDecode") { args ->
        val bytes = (args[0] as UByteArray).asByteArray()
        val pending = if (args[2] as Boolean) bytes.utf8Tail() else 0
        val input = ByteBuffer.wrap(bytes, 0, bytes.size - pending)
        val action = if (args[1] as Boolean) CodingErrorAction.REPORT else CodingErrorAction.REPLACE
        val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(action).onUnmappableCharacter(action)
        try {
            JSONArray().put(decoder.decode(input).toString()).put(pending).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }
    function("__winterBase64") { args ->
        Base64.encodeToString((args[0] as UByteArray).asByteArray(), Base64.NO_WRAP)
    }
    function("__winterUnbase64") { args ->
        Base64.decode(args[0] as String, Base64.DEFAULT).asUByteArray()
    }
    function("__winterSha256") { args ->
        MessageDigest.getInstance("SHA-256").digest((args[0] as UByteArray).asByteArray()).asUByteArray()
    }
    fun bindHmac(name: String, algorithm: String) {
        function(name) { args ->
            val mac = Mac.getInstance(algorithm)
            mac.init(SecretKeySpec((args[0] as UByteArray).asByteArray(), mac.algorithm))
            mac.doFinal((args[1] as UByteArray).asByteArray()).asUByteArray()
        }
    }
    bindHmac("__winterHmac", "HmacSHA256")
    bindHmac("__winterHmacSha1", "HmacSHA1")
    function("__winterRandom") { args ->
        val count = (args[0] as Number).toInt()
        require(count in 0..65536)
        ByteArray(count).also(random::nextBytes).asUByteArray()
    }
    function("__winterUuid") { UUID.randomUUID().toString() }
    function("__winterSegments") { args ->
        val locale = Locale.forLanguageTag(args[1] as String)
        val iterator = when (args[2]) {
            "word" -> BreakIterator.getWordInstance(locale)
            "sentence" -> BreakIterator.getSentenceInstance(locale)
            else -> BreakIterator.getCharacterInstance(locale)
        }
        iterator.setText(args[0] as String)
        val boundaries = JSONArray()
        var index = iterator.next()
        while (index != BreakIterator.DONE) {
            boundaries.put(index).put(iterator.ruleStatus >= BreakIterator.WORD_NUMBER)
            index = iterator.next()
        }
        boundaries.toString()
    }
    function("__winterUrl") { args ->
        val input = args[0] as String
        val base = args[1] as String
        val parsed = if (base.isEmpty()) input.toHttpUrlOrNull() else base.toHttpUrlOrNull()?.resolve(input)
        parsed?.run {
            JSONObject()
                .put("protocol", "$scheme:")
                .put("hostname", if (':' in host) "[$host]" else host)
                .put("port", if (port == okhttp3.HttpUrl.defaultPort(scheme)) "" else port.toString())
                .put("username", encodedUsername)
                .put("password", encodedPassword)
                .put("pathname", encodedPath)
                .put("search", encodedQuery?.let { "?$it" } ?: "")
                .put("hash", encodedFragment?.let { "#$it" } ?: "")
                .toString()
        }
    }
}
