package com.biliscript.reader

import com.biliscript.mobile.me.QrGenerateResult
import kotlinx.serialization.json.*

private val loginNames = setOf("SESSDATA", "DedeUserID", "bili_jct", "buvid3", "buvid4")

private fun parseLoginFields(raw: String, separator: Char): BiliCredentials? {
    if (raw.length > 16_384 || raw.any { it.isISOControl() }) return null
    val cookies = mutableMapOf<String, String>()
    for (part in raw.split(separator)) {
        val name = part.substringBefore('=').trim()
        if (name !in loginNames) continue
        val value = part.substringAfter('=', "").trim()
        if (cookies.put(name, value) != null) return null
    }
    return BiliCredentials.login(cookies)
}

internal fun manualCredentials(raw: String): BiliCredentials? =
    parseLoginFields(raw.trim().removePrefix("Cookie:").trim(), ';')

internal sealed interface BiliScanResult {
    data object Waiting : BiliScanResult
    data object Scanned : BiliScanResult
    data object Expired : BiliScanResult
    data object Verification : BiliScanResult
    class Approved(val credentials: BiliCredentials) : BiliScanResult
}

internal fun loginQr(payload: JsonObject): QrGenerateResult {
    check(payload.getValue("code").jsonPrimitive.int == 0)
    val data = payload.getValue("data").jsonObject
    return checkNotNull(QrGenerateResult.parse(data.string("url"), data.string("qrcode_key")))
}

internal fun loginPoll(payload: JsonObject, cookies: BiliCredentials?): BiliScanResult {
    check(payload.getValue("code").jsonPrimitive.int == 0)
    val data = payload.getValue("data").jsonObject
    if (payload["status"]?.jsonPrimitive?.intOrNull == 2 || data["status"]?.jsonPrimitive?.intOrNull == 2) {
        return BiliScanResult.Verification
    }
    return when (data.getValue("code").jsonPrimitive.int) {
        86101 -> BiliScanResult.Waiting
        86090 -> BiliScanResult.Scanned
        86038 -> BiliScanResult.Expired
        0 -> {
            val callback = data["url"]?.jsonPrimitive?.contentOrNull.orEmpty()
            // 只在本机解析官方回调中的字段。既不跟随地址，也不将回调传回界面。
            val fields = if (callback.isEmpty()) null else {
                check(callback.none { it <= ' ' || it == '\\' })
                check(callback.startsWith("https://passport.bilibili.com/") ||
                    callback.startsWith("https://passport.biligame.com/") ||
                    callback.startsWith("https://account.bilibili.com/") ||
                    callback.startsWith("https://www.bilibili.com/"))
                parseLoginFields(callback.substringAfter('?', "").substringBefore('#'), '&')
            }
            if (cookies != null && fields != null) check(cookies.matches(fields))
            val approved = cookies ?: fields
            if (approved == null) BiliScanResult.Verification else BiliScanResult.Approved(approved)
        }
        else -> error("B 站未确认扫码登录。")
    }
}
