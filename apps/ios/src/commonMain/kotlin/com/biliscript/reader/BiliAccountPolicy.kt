package com.biliscript.reader

import com.biliscript.mobile.me.AuthAccountState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

private const val API = "https://api.bilibili.com"
private const val NAV = "$API/x/web-interface/nav"
private val playbackReads = setOf(
    "$API/x/player/playurl", "$API/pgc/player/web/playurl", "$API/pugv/player/web/playurl"
)
private val videoReads = playbackReads + setOf("$API/x/player/wbi/v2", "$API/x/player/v2")
private val libraryReads = setOf(
    "$API/x/web-interface/history/cursor", "$API/x/v2/history/toview/web",
    "$API/x/v3/fav/folder/created/list-all", "$API/x/v3/fav/folder/collected/list",
    "$API/x/v3/fav/resource/list", "$API/x/space/fav/season/list"
)

private fun String.isCookieValue() = isNotEmpty() && length <= 4096 && all {
    it in '!'..'~' && it !in "\";,\\"
}

// 登录只保留 GET 所需的字段。百分号转义属于 Cookie 原值，不能再解码。
internal class BiliCredentials private constructor(
    val mid: Long, private val session: String, private val device3: String?, private val device4: String?
) {
    fun matches(other: BiliCredentials) = mid == other.mid && session == other.session

    fun header(): String = buildList {
        device3?.let { add("buvid3=$it") }
        device4?.let { add("buvid4=$it") }
        add("SESSDATA=$session")
        add("DedeUserID=$mid")
    }.joinToString("; ")

    fun encode(profile: AuthAccountState.Authenticated): ByteArray {
        require(profile.mid == mid)
        return buildJsonObject {
            put("mid", mid)
            put("uname", profile.uname)
            put("session", session)
            device3?.let { put("device3", it) }
            device4?.let { put("device4", it) }
        }.toString().encodeToByteArray()
    }

    companion object {
        private fun make(id: String?, value: String?, device3: String?, device4: String?): BiliCredentials? {
            val mid = id?.toLongOrNull()?.takeIf { it > 0L && it.toString() == id } ?: return null
            if (value == null || !value.isCookieValue()) return null
            return BiliCredentials(mid, value, device3?.takeIf { it.isCookieValue() }, device4?.takeIf { it.isCookieValue() })
        }

        fun login(cookies: Map<String, String>): BiliCredentials? {
            if (cookies["bili_jct"]?.isCookieValue() != true) return null
            return make(cookies["DedeUserID"], cookies["SESSDATA"], cookies["buvid3"], cookies["buvid4"])
        }

        fun decode(bytes: ByteArray): Pair<BiliCredentials, AuthAccountState.Authenticated>? {
            val record = runCatching { Json.parseToJsonElement(bytes.decodeToString()).jsonObject }.getOrNull() ?: return null
            fun string(key: String) = (record[key] as? JsonPrimitive)?.contentOrNull
            val credentials = make(string("mid"), string("session"), string("device3"), string("device4")) ?: return null
            val uname = string("uname")?.takeIf { it.isNotBlank() } ?: return null
            return credentials to AuthAccountState.Authenticated(credentials.mid, uname)
        }
    }
}

internal fun isBiliPlaybackRequest(address: String) = address.substringBefore('?') in playbackReads

internal enum class BiliAccess { LIBRARY, VIDEO }

internal enum class BiliSuspension(val message: String) {
    EXPIRED("B 站登录已失效，请重新登录。"),
    RISK("B 站触发风控，请稍后或完成官方验证后再恢复请求。"),
    CLOSED("账号已更换或退出，请重新打开。")
}

// 每次登录、恢复请求都创建新授权。旧任务只能看到自己原来的身份，失效后无法重新取回 Cookie。
internal class BiliPermit(
    credentials: BiliCredentials, private val onStop: (BiliSuspension) -> Unit
) {
    private val active = MutableStateFlow<BiliCredentials?>(credentials)
    val mid = credentials.mid
    private val reason = MutableStateFlow<BiliSuspension?>(null)
    val suspension get() = reason.value

    fun revoke(cause: BiliSuspension) {
        if (!reason.compareAndSet(null, cause)) return
        active.value = null
        onStop(cause)
    }

    fun checkActive() {
        suspension?.let { error(it.message) }
    }

    fun cookieFor(url: String, method: String, access: BiliAccess): String? {
        checkActive()
        if (method != "GET" || '#' in url || url.any { it <= ' ' || it == '\\' }) return null
        val target = url.substringBefore('?')
        val allowed = when (access) {
            BiliAccess.VIDEO -> videoReads
            BiliAccess.LIBRARY -> libraryReads
        }
        if (target != NAV && target !in allowed) return null
        return active.value?.header()
    }

    fun inspect(status: Int, body: ByteArray) {
        checkActive()
        if (status == 412 || status == 429) revoke(BiliSuspension.RISK)
        checkActive()
        if (status !in 200..299 || body.isEmpty()) return
        val payload = runCatching { Json.parseToJsonElement(body.decodeToString()).jsonObject }.getOrNull() ?: return
        val code = (payload["code"] as? JsonPrimitive)?.intOrNull
        val data = payload["data"] as? JsonObject
        val loggedIn = (data?.get("isLogin") as? JsonPrimitive)?.booleanOrNull
        val voucher = (data?.get("v_voucher") as? JsonPrimitive)?.contentOrNull
        val account = (data?.get("mid") as? JsonPrimitive)?.longOrNull
        when {
            code == -352 || code == -412 || code == -509 || !voucher.isNullOrBlank() -> revoke(BiliSuspension.RISK)
            code == -101 || code == 0 && (loggedIn == false || loggedIn == true && account != null && account != mid) ->
                revoke(BiliSuspension.EXPIRED)
        }
        checkActive()
    }
}
