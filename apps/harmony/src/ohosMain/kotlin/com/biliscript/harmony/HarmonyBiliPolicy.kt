package com.biliscript.harmony

import com.biliscript.mobile.core.*
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.QrGenerateResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

private val BILI_LOGIN_COOKIE_NAMES = setOf("SESSDATA", "DedeUserID", "bili_jct", "buvid3", "buvid4")

// 仅保留 GET 所需的 B 站会话字段；SESSDATA 含字面百分号转义，严禁 URL 解码。
internal class HarmonyBiliCredentials private constructor(
    val mid: Long,
    private val session: String,
    private val device3: String?,
    private val device4: String?
) {
    fun matches(other: HarmonyBiliCredentials): Boolean = mid == other.mid && session == other.session

    fun header(): String = buildList {
        device3?.let { add("buvid3=$it") }
        device4?.let { add("buvid4=$it") }
        add("SESSDATA=$session")
        add("DedeUserID=$mid")
    }.joinToString("; ")

    fun encode(profile: AuthAccountState.Authenticated): String {
        require(profile.mid == mid)
        return buildJsonObject {
            put("mid", mid)
            put("uname", profile.uname)
            profile.faceUrl?.takeIf { it.isNotBlank() }?.let { put("face", it) }
            put("session", session)
            device3?.let { put("device3", it) }
            device4?.let { put("device4", it) }
        }.toString()
    }

    companion object {
        private fun make(
            id: String?,
            value: String?,
            device3: String?,
            device4: String?
        ): HarmonyBiliCredentials? {
            val mid = id?.toLongOrNull()?.takeIf { it > 0L && it.toString() == id } ?: return null
            if (value == null || !isBiliCookieValue(value)) return null
            return HarmonyBiliCredentials(
                mid = mid,
                session = value,
                device3 = device3?.takeIf(::isBiliCookieValue),
                device4 = device4?.takeIf(::isBiliCookieValue)
            )
        }

        fun login(cookies: Map<String, String>): HarmonyBiliCredentials? {
            if (cookies["bili_jct"]?.let(::isBiliCookieValue) != true) return null
            return make(cookies["DedeUserID"], cookies["SESSDATA"], cookies["buvid3"], cookies["buvid4"])
        }

        fun decode(raw: String): Pair<HarmonyBiliCredentials, AuthAccountState.Authenticated>? {
            val record = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
            fun string(key: String): String? = (record[key] as? JsonPrimitive)?.contentOrNull
            val credentials = make(string("mid"), string("session"), string("device3"), string("device4")) ?: return null
            val uname = string("uname")?.takeIf { it.isNotBlank() } ?: return null
            val face = string("face")?.takeIf { it.isNotBlank() }
            return credentials to AuthAccountState.Authenticated(credentials.mid, uname, face)
        }
    }
}

internal enum class HarmonyBiliAccess { LIBRARY, VIDEO }

internal enum class HarmonyBiliSuspension(val message: String) {
    EXPIRED("B 站登录已失效，请重新登录。"),
    RISK("B 站触发风控，请稍后或完成官方验证后再恢复请求。"),
    CLOSED("账号已更换或退出，请重新打开。")
}

// 仅在显式授权的 B 站读取请求中使用；凭据换取、状态校验与失效撤销均留在原生层。
internal interface HarmonyBiliRequestSession {
    fun cookieFor(url: String, method: String): String?
    fun checkActive()
    fun inspect(status: Int, body: ByteArray)
}

// 每次登录或恢复都会签发独立授权；撤销后立即清除内存凭据，旧任务及迟到响应一律中止。
internal class HarmonyBiliPermit(
    credentials: HarmonyBiliCredentials,
    private val onStop: (HarmonyBiliSuspension) -> Unit
) {
    private val active = MutableStateFlow<HarmonyBiliCredentials?>(credentials)
    val mid: Long = credentials.mid
    private val reason = MutableStateFlow<HarmonyBiliSuspension?>(null)
    val suspension: HarmonyBiliSuspension? get() = reason.value

    fun revoke(cause: HarmonyBiliSuspension) {
        if (!reason.compareAndSet(null, cause)) return
        active.value = null
        onStop(cause)
    }

    fun checkActive() {
        suspension?.let { error(it.message) }
    }

    fun cookieFor(url: String, method: String, access: HarmonyBiliAccess): String? {
        checkActive()
        val allowed = when (access) {
            HarmonyBiliAccess.VIDEO -> BILI_VIDEO_READ_PATHS
            HarmonyBiliAccess.LIBRARY -> BILI_LIBRARY_READ_PATHS
        }
        if (!isBiliAllowedReadUrl(url, method, allowed)) return null
        return active.value?.header()
    }

    fun inspect(status: Int, body: ByteArray) {
        checkActive()
        if (isBiliRiskHttpStatus(status)) revoke(HarmonyBiliSuspension.RISK)
        checkActive()
        if (status !in 200..299 || body.isEmpty()) return
        val payload = runCatching { Json.parseToJsonElement(body.decodeToString()).jsonObject }.getOrNull() ?: return
        val code = (payload["code"] as? JsonPrimitive)?.intOrNull
        val data = payload["data"] as? JsonObject
        val loggedIn = (data?.get("isLogin") as? JsonPrimitive)?.booleanOrNull
        val voucher = (data?.get("v_voucher") as? JsonPrimitive)?.contentOrNull
        val account = (data?.get("mid") as? JsonPrimitive)?.longOrNull
        when {
            isBiliRiskPayload(code, voucher) -> revoke(HarmonyBiliSuspension.RISK)
            isBiliExpiredPayload(code, loggedIn, account, mid) -> revoke(HarmonyBiliSuspension.EXPIRED)
        }
        checkActive()
    }

    fun asSession(access: HarmonyBiliAccess): HarmonyBiliRequestSession = object : HarmonyBiliRequestSession {
        override fun cookieFor(url: String, method: String): String? = this@HarmonyBiliPermit.cookieFor(url, method, access)
        override fun checkActive() = this@HarmonyBiliPermit.checkActive()
        override fun inspect(status: Int, body: ByteArray) = this@HarmonyBiliPermit.inspect(status, body)
    }
}

internal sealed interface HarmonyBiliScanResult {
    data object Waiting : HarmonyBiliScanResult
    data object Scanned : HarmonyBiliScanResult
    data object Expired : HarmonyBiliScanResult
    data object Verification : HarmonyBiliScanResult
    class Approved(val credentials: HarmonyBiliCredentials) : HarmonyBiliScanResult
}

internal fun parseHarmonyLoginFields(raw: String, separator: Char): HarmonyBiliCredentials? =
    parseBiliStrictLoginFields(raw, separator, BILI_LOGIN_COOKIE_NAMES)?.let(HarmonyBiliCredentials::login)

internal fun parseHarmonyManualCredentials(raw: String): HarmonyBiliCredentials? =
    parseHarmonyLoginFields(
        raw.trim().removePrefix("Cookie:").removePrefix("cookie:").trim(),
        ';'
    )

internal fun parseHarmonySetCookieCredentials(setCookieHeaders: List<String>): HarmonyBiliCredentials? {
    if (setCookieHeaders.isEmpty()) return null
    val fields = linkedMapOf<String, String>()
    for (header in setCookieHeaders) {
        val pair = header.substringBefore(';')
        val eq = pair.indexOf('=')
        if (eq <= 0) continue
        val name = pair.substring(0, eq).trim()
        if (name !in BILI_LOGIN_COOKIE_NAMES) continue
        val value = pair.substring(eq + 1).trim()
        val previous = fields.put(name, value)
        if (previous != null && previous != value) return null
    }
    return HarmonyBiliCredentials.login(fields)
}

internal fun parseHarmonyLoginQr(payload: JsonObject): QrGenerateResult {
    check(payload.getValue("code").jsonPrimitive.int == 0) { "二维码接口返回异常" }
    val data = payload.getValue("data").jsonObject
    val url = data.getValue("url").jsonPrimitive.content
    val key = data.getValue("qrcode_key").jsonPrimitive.content
    return checkNotNull(QrGenerateResult.parse(url, key)) { "二维码链接校验失败" }
}

internal fun parseHarmonyLoginPoll(
    payload: JsonObject,
    cookies: HarmonyBiliCredentials?
): HarmonyBiliScanResult {
    check(payload.getValue("code").jsonPrimitive.int == 0) { "轮询接口返回异常" }
    val data = payload.getValue("data").jsonObject
    if (payload["status"]?.jsonPrimitive?.intOrNull == BILI_QR_RISK_STATUS ||
        data["status"]?.jsonPrimitive?.intOrNull == BILI_QR_RISK_STATUS
    ) {
        return HarmonyBiliScanResult.Verification
    }
    return when (data.getValue("code").jsonPrimitive.int) {
        BILI_QR_POLL_WAITING -> HarmonyBiliScanResult.Waiting
        BILI_QR_POLL_SCANNED -> HarmonyBiliScanResult.Scanned
        BILI_QR_POLL_EXPIRED -> HarmonyBiliScanResult.Expired
        BILI_QR_POLL_CONFIRMED -> {
            val callback = data["url"]?.jsonPrimitive?.contentOrNull.orEmpty()
            // 仅在本机解析官方回调参数，不跟随重定向也不把回调链接暴露到界面。
            val fields = if (callback.isEmpty()) null else {
                check(isBiliOfficialLoginCallbackUrl(callback)) { "登录回调地址不在官方白名单内" }
                parseHarmonyLoginFields(callback.substringAfter('?', "").substringBefore('#'), '&')
            }
            if (cookies != null && fields != null) {
                check(cookies.matches(fields)) { "Set-Cookie 与回调凭据不一致" }
            }
            val approved = cookies ?: fields
            if (approved == null) HarmonyBiliScanResult.Verification else HarmonyBiliScanResult.Approved(approved)
        }
        else -> error("B 站未确认扫码登录。")
    }
}
