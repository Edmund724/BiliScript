package com.biliscript.reader

import com.biliscript.mobile.core.BILI_QR_POLL_CONFIRMED
import com.biliscript.mobile.core.BILI_QR_POLL_EXPIRED
import com.biliscript.mobile.core.BILI_QR_POLL_SCANNED
import com.biliscript.mobile.core.BILI_QR_POLL_WAITING
import com.biliscript.mobile.core.BILI_QR_RISK_STATUS
import com.biliscript.mobile.core.isBiliOfficialLoginCallbackUrl
import com.biliscript.mobile.core.parseBiliStrictLoginFields
import com.biliscript.mobile.me.QrGenerateResult
import kotlinx.serialization.json.*

private val loginNames = setOf("SESSDATA", "DedeUserID", "bili_jct", "buvid3", "buvid4")

private fun parseLoginFields(raw: String, separator: Char): BiliCredentials? =
    parseBiliStrictLoginFields(raw, separator, loginNames)?.let(BiliCredentials::login)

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
    if (payload["status"]?.jsonPrimitive?.intOrNull == BILI_QR_RISK_STATUS ||
        data["status"]?.jsonPrimitive?.intOrNull == BILI_QR_RISK_STATUS
    ) {
        return BiliScanResult.Verification
    }
    return when (data.getValue("code").jsonPrimitive.int) {
        BILI_QR_POLL_WAITING -> BiliScanResult.Waiting
        BILI_QR_POLL_SCANNED -> BiliScanResult.Scanned
        BILI_QR_POLL_EXPIRED -> BiliScanResult.Expired
        BILI_QR_POLL_CONFIRMED -> {
            val callback = data["url"]?.jsonPrimitive?.contentOrNull.orEmpty()
            // 只在本机解析官方回调中的字段。既不跟随地址，也不将回调传回界面。
            val fields = if (callback.isEmpty()) null else {
                check(isBiliOfficialLoginCallbackUrl(callback))
                parseLoginFields(callback.substringAfter('?', "").substringBefore('#'), '&')
            }
            if (cookies != null && fields != null) check(cookies.matches(fields))
            val approved = cookies ?: fields
            if (approved == null) BiliScanResult.Verification else BiliScanResult.Approved(approved)
        }
        else -> error("B 站未确认扫码登录。")
    }
}
