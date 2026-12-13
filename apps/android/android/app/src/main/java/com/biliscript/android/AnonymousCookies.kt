package com.biliscript.android

import okhttp3.Cookie
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

internal class AnonymousCookies {
    private val allowed = setOf("buvid3", "buvid4", "bili_ticket")
    private val values = mutableMapOf<String, Cookie>()

    @Synchronized
    fun initialize(send: (Request) -> Response) {
        removeExpired()
        if (values.containsKey("buvid3") && values.containsKey("buvid4")) return
        val request = Request.Builder()
            .url("https://api.bilibili.com/x/frontend/finger/spi")
            .header("Referer", "https://www.bilibili.com/")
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
        return values.values.filter { it.matches(url) }
            .joinToString("; ") { "${it.name}=${it.value}" }
            .ifEmpty { null }
    }
}
