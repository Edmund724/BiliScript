package com.biliscript.android.auth

import com.biliscript.android.NativeStorage
import com.biliscript.android.cleanCredential
import org.json.JSONObject

internal data class BiliCredentials(
    val sessdata: String,
    val biliJct: String,
    val dedeUserId: String,
    val dedeUserIdCkMd5: String? = null,
    val refreshToken: String? = null,
    val buvid3: String? = null,
    val buvid4: String? = null,
    val uname: String? = null,
    val faceUrl: String? = null,
    val lastRefreshCheckMs: Long = 0L
) {
    fun midOrZero(): Long = dedeUserId.toLongOrNull() ?: 0L
}

internal fun sanitizeRawCredential(value: String): String =
    cleanCredential(value).trim()

// SESSDATA 常含原始 %2C，解析查询参数时必须按字面拆解，禁止 URLDecoder 或 Uri.getQueryParameter 解码。
internal fun parseEncodedQueryParams(rawUrl: String): Map<String, String> {
    val qIndex = rawUrl.indexOf('?')
    if (qIndex < 0 || qIndex + 1 >= rawUrl.length) return emptyMap()
    val query = rawUrl.substring(qIndex + 1).substringBefore('#')
    if (query.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (segment in query.split('&')) {
        if (segment.isEmpty()) continue
        val eq = segment.indexOf('=')
        if (eq <= 0) continue
        val key = sanitizeRawCredential(segment.substring(0, eq))
        val value = sanitizeRawCredential(segment.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun parseSetCookieHeaders(setCookieHeaders: List<String>): Map<String, String> {
    if (setCookieHeaders.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (header in setCookieHeaders) {
        val pair = header.substringBefore(';')
        val eq = pair.indexOf('=')
        if (eq <= 0) continue
        val key = sanitizeRawCredential(pair.substring(0, eq))
        val value = sanitizeRawCredential(pair.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun parseRawCookieHeader(rawCookieText: String): Map<String, String> {
    val cleaned = cleanCredential(rawCookieText)
        .trim()
        .removePrefix("Cookie:")
        .removePrefix("cookie:")
        .trim()
    if (cleaned.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (segment in cleaned.split(';')) {
        val eq = segment.indexOf('=')
        if (eq <= 0) continue
        val key = sanitizeRawCredential(segment.substring(0, eq))
        val value = sanitizeRawCredential(segment.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun extractCredentialsFromResponse(
    setCookieHeaders: List<String>,
    callbackUrl: String?,
    refreshToken: String? = null
): BiliCredentials? {
    val combined = LinkedHashMap<String, String>()
    if (!callbackUrl.isNullOrBlank()) {
        combined.putAll(parseEncodedQueryParams(callbackUrl))
    }
    combined.putAll(parseSetCookieHeaders(setCookieHeaders))

    val sessdata = combined["SESSDATA"]?.takeIf { it.isNotBlank() && !it.contains(';') } ?: return null
    val biliJct = combined["bili_jct"]?.takeIf { it.isNotBlank() && !it.contains(';') } ?: return null
    val dedeUserId = combined["DedeUserID"]?.takeIf { it.isNotBlank() && !it.contains(';') } ?: return null

    val effectiveRefreshToken = refreshToken
        ?.let(::sanitizeRawCredential)
        ?.ifEmpty { null }
        ?: combined["refresh_token"]
        ?: combined["ac_time_value"]

    return BiliCredentials(
        sessdata = sessdata,
        biliJct = biliJct,
        dedeUserId = dedeUserId,
        dedeUserIdCkMd5 = combined["DedeUserID__ckMd5"],
        refreshToken = effectiveRefreshToken,
        buvid3 = combined["buvid3"],
        buvid4 = combined["buvid4"]
    )
}

internal fun parseManualCookieInput(
    rawCookie: String,
    rawRefreshToken: String? = null
): Result<BiliCredentials> {
    val parsed = parseRawCookieHeader(rawCookie)
    val sessdata = parsed["SESSDATA"]
    val biliJct = parsed["bili_jct"]
    val dedeUserId = parsed["DedeUserID"]

    val missing = buildList {
        if (sessdata.isNullOrBlank()) add("SESSDATA")
        if (biliJct.isNullOrBlank()) add("bili_jct")
        if (dedeUserId.isNullOrBlank()) add("DedeUserID")
    }
    if (missing.isNotEmpty()) {
        return Result.failure(
            IllegalArgumentException("Cookie 缺少必要字段：${missing.joinToString("、")}，请复制完整 B 站 Cookie 后重试。")
        )
    }

    val refreshToken = rawRefreshToken
        ?.let(::sanitizeRawCredential)
        ?.ifEmpty { null }
        ?: parsed["ac_time_value"]
        ?: parsed["refresh_token"]

    return Result.success(
        BiliCredentials(
            sessdata = requireNotNull(sessdata),
            biliJct = requireNotNull(biliJct),
            dedeUserId = requireNotNull(dedeUserId),
            dedeUserIdCkMd5 = parsed["DedeUserID__ckMd5"],
            refreshToken = refreshToken,
            buvid3 = parsed["buvid3"],
            buvid4 = parsed["buvid4"]
        )
    )
}

internal class BiliCredentialStore(
    private val storage: NativeStorage
) {
    private val lock = Any()

    fun read(): BiliCredentials? = synchronized(lock) {
        val raw = runCatching { storage.readCredential(CREDENTIAL_KEY) }.getOrNull() ?: return null
        parseJson(raw)
    }

    fun save(credentials: BiliCredentials): BiliCredentials = synchronized(lock) {
        val sanitized = credentials.copy(
            sessdata = sanitizeRawCredential(credentials.sessdata),
            biliJct = sanitizeRawCredential(credentials.biliJct),
            dedeUserId = sanitizeRawCredential(credentials.dedeUserId),
            dedeUserIdCkMd5 = credentials.dedeUserIdCkMd5?.let(::sanitizeRawCredential)?.ifEmpty { null },
            refreshToken = credentials.refreshToken?.let(::sanitizeRawCredential)?.ifEmpty { null },
            buvid3 = credentials.buvid3?.let(::sanitizeRawCredential)?.ifEmpty { null },
            buvid4 = credentials.buvid4?.let(::sanitizeRawCredential)?.ifEmpty { null },
            uname = credentials.uname?.let(::sanitizeRawCredential)?.ifEmpty { null },
            faceUrl = credentials.faceUrl?.let(::sanitizeRawCredential)?.ifEmpty { null }
        )
        require(sanitized.sessdata.isNotBlank() && sanitized.biliJct.isNotBlank() && sanitized.dedeUserId.isNotBlank()) {
            "缺少有效的 B 站登录凭据字段。"
        }
        storage.writeCredential(CREDENTIAL_KEY, serializeJson(sanitized))
        sanitized
    }

    fun updateProfile(uname: String?, faceUrl: String?): BiliCredentials? = synchronized(lock) {
        val current = read() ?: return null
        val updated = current.copy(
            uname = uname?.let(::sanitizeRawCredential)?.ifEmpty { null } ?: current.uname,
            faceUrl = faceUrl?.let(::sanitizeRawCredential)?.ifEmpty { null } ?: current.faceUrl
        )
        save(updated)
    }

    fun updateLastRefreshCheck(timestampMs: Long): BiliCredentials? = synchronized(lock) {
        val current = read() ?: return null
        save(current.copy(lastRefreshCheckMs = timestampMs))
    }

    fun clear() = synchronized(lock) {
        storage.deleteCredential(CREDENTIAL_KEY)
    }

    fun toCookieMap(credentials: BiliCredentials?, forRefresh: Boolean = false): Map<String, String> {
        val active = credentials ?: return emptyMap()
        val cookies = LinkedHashMap<String, String>()
        active.buvid3?.takeIf { it.isNotBlank() }?.let { cookies["buvid3"] = it }
        active.buvid4?.takeIf { it.isNotBlank() }?.let { cookies["buvid4"] = it }
        cookies["SESSDATA"] = active.sessdata
        cookies["DedeUserID"] = active.dedeUserId
        if (forRefresh) {
            cookies["bili_jct"] = active.biliJct
            active.dedeUserIdCkMd5?.takeIf { it.isNotBlank() }?.let { cookies["DedeUserID__ckMd5"] = it }
        }
        return cookies
    }

    fun toCookieHeader(credentials: BiliCredentials, forRefresh: Boolean): String =
        toCookieMap(credentials, forRefresh).entries.joinToString("; ") { (k, v) -> "$k=$v" }

    private fun serializeJson(c: BiliCredentials): String = JSONObject()
        .put("sessdata", c.sessdata)
        .put("biliJct", c.biliJct)
        .put("dedeUserId", c.dedeUserId)
        .put("dedeUserIdCkMd5", c.dedeUserIdCkMd5 ?: JSONObject.NULL)
        .put("refreshToken", c.refreshToken ?: JSONObject.NULL)
        .put("buvid3", c.buvid3 ?: JSONObject.NULL)
        .put("buvid4", c.buvid4 ?: JSONObject.NULL)
        .put("uname", c.uname ?: JSONObject.NULL)
        .put("faceUrl", c.faceUrl ?: JSONObject.NULL)
        .put("lastRefreshCheckMs", c.lastRefreshCheckMs)
        .toString()

    private fun parseJson(raw: String): BiliCredentials? = runCatching {
        val obj = JSONObject(raw)
        val sessdata = sanitizeRawCredential(obj.optString("sessdata"))
        val biliJct = sanitizeRawCredential(obj.optString("biliJct"))
        val dedeUserId = sanitizeRawCredential(obj.optString("dedeUserId"))
        if (sessdata.isEmpty() || biliJct.isEmpty() || dedeUserId.isEmpty()) return null
        fun optNullable(name: String): String? =
            if (obj.isNull(name)) null else sanitizeRawCredential(obj.optString(name)).ifEmpty { null }
        BiliCredentials(
            sessdata = sessdata,
            biliJct = biliJct,
            dedeUserId = dedeUserId,
            dedeUserIdCkMd5 = optNullable("dedeUserIdCkMd5"),
            refreshToken = optNullable("refreshToken"),
            buvid3 = optNullable("buvid3"),
            buvid4 = optNullable("buvid4"),
            uname = optNullable("uname"),
            faceUrl = optNullable("faceUrl"),
            lastRefreshCheckMs = obj.optLong("lastRefreshCheckMs", 0L)
        )
    }.getOrNull()

    companion object {
        const val CREDENTIAL_KEY = "bili_session_v1"
    }
}
