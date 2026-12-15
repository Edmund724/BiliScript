package com.biliscript.android

import okhttp3.Cookie
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

internal class AnonymousCookies(
    private val authCookies: (() -> Map<String, String>)? = null
) {
    private val allowed = setOf("buvid3", "buvid4", "bili_ticket")
    private val authAllowed = setOf("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "buvid3", "buvid4")
    private val values = mutableMapOf<String, Cookie>()

    private fun activeAuthCookies(): Map<String, String> {
        val raw = authCookies?.invoke().orEmpty()
        if (raw.isEmpty()) return emptyMap()
        val sanitized = LinkedHashMap<String, String>(raw.size)
        for ((name, value) in raw) {
            if (name !in authAllowed) continue
            val clean = cleanCredential(value).trim()
            if (clean.isEmpty() || clean.contains(';')) continue
            sanitized[name] = clean
        }
        return sanitized
    }

    @Synchronized
    fun initialize(send: (Request) -> Response) {
        removeExpired()
        val auth = activeAuthCookies()
        val hasBuvid3 = values.containsKey("buvid3") || auth.containsKey("buvid3")
        val hasBuvid4 = values.containsKey("buvid4") || auth.containsKey("buvid4")
        if (hasBuvid3 && hasBuvid4) return
        val request = Request.Builder()
            .url("https://api.bilibili.com/x/frontend/finger/spi")
            .header("User-Agent", BILI_USER_AGENT)
            .header("Referer", BILI_REFERER)
            .header("Origin", BILI_ORIGIN)
            .build()
        send(request).use { response ->
            if (!response.isSuccessful) throw HttpFailure("匿名标识请求失败，HTTP ${response.code}")
            val json = JSONObject(response.body!!.string())
            val code = json.getInt("code")
            if (code != 0) throw HttpFailure("匿名标识请求被拒绝，站点返回码 $code")
            val data = json.getJSONObject("data")
            val ids = listOf("buvid3" to "b_3", "buvid4" to "b_4").map { (name, field) ->
                val id = data.getString(field)
                require(id.isNotBlank() && id.none { it == ';' || it == ',' || it.isWhitespace() })
                Cookie.Builder().name(name).value(id).domain("bilibili.com").secure().build()
            }
            ids.forEach { values[it.name] = it }
            accept(request.url, response.headers)
        }
    }

    @Synchronized
    fun accept(url: HttpUrl, headers: Headers) {
        if (!url.belongsTo("bilibili.com")) return
        for (cookie in Cookie.parseAll(url, headers)) {
            if (cookie.name in allowed) values[cookie.name] = cookie
        }
    }

    private fun removeExpired() {
        val now = System.currentTimeMillis()
        values.values.removeAll { it.expiresAt <= now }
    }

    @Synchronized
    fun header(url: HttpUrl): String? {
        removeExpired()
        val merged = LinkedHashMap<String, String>()
        for (cookie in values.values) {
            if (cookie.matches(url)) {
                merged[cookie.name] = cookie.value
            }
        }
        if (url.belongsTo("bilibili.com")) {
            val auth = activeAuthCookies()
            for ((name, value) in auth) {
                if (name == "buvid3" || name == "buvid4") {
                    merged.putIfAbsent(name, value)
                } else {
                    merged[name] = value
                }
            }
        }
        if (merged.isEmpty()) return null
        return merged.entries.joinToString("; ") { (name, value) -> "$name=$value" }
    }
}
