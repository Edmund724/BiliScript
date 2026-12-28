package com.biliscript.mobile.core

internal const val BILI_API_ORIGIN = "https://api.bilibili.com"
internal const val BILI_NAV_PATH = "/x/web-interface/nav"

internal val BILI_PLAYBACK_READ_PATHS = setOf(
    "/x/player/playurl",
    "/pgc/player/web/playurl",
    "/pugv/player/web/playurl"
)

internal val BILI_VIDEO_READ_PATHS = BILI_PLAYBACK_READ_PATHS + setOf(
    "/x/player/wbi/v2",
    "/x/player/v2"
)

internal val BILI_LIBRARY_READ_PATHS = setOf(
    "/x/web-interface/history/cursor",
    "/x/v2/history/toview/web",
    "/x/v3/fav/folder/created/list-all",
    "/x/v3/fav/folder/collected/list",
    "/x/v3/fav/resource/list",
    "/x/space/fav/season/list"
)

internal val BILI_SESSION_READ_PATHS =
    BILI_VIDEO_READ_PATHS + BILI_LIBRARY_READ_PATHS + BILI_NAV_PATH

internal const val BILI_QR_POLL_WAITING = 86101
internal const val BILI_QR_POLL_SCANNED = 86090
internal const val BILI_QR_POLL_EXPIRED = 86038
internal const val BILI_QR_POLL_CONFIRMED = 0
internal const val BILI_QR_RISK_STATUS = 2

private val BILI_LOGIN_CALLBACK_PREFIXES = listOf(
    "https://passport.bilibili.com/",
    "https://passport.biligame.com/",
    "https://account.bilibili.com/",
    "https://www.bilibili.com/"
)

internal fun isBiliCookieValue(value: String): Boolean =
    value.isNotEmpty() && value.length <= 4096 && value.all {
        it in '!'..'~' && it !in "\";,\\"
    }

internal fun isBiliPlaybackReadUrl(address: String): Boolean {
    val target = address.substringBefore('?')
    if (!target.startsWith(BILI_API_ORIGIN)) return false
    return target.removePrefix(BILI_API_ORIGIN) in BILI_PLAYBACK_READ_PATHS
}

internal fun isBiliAllowedReadUrl(url: String, method: String, allowedPaths: Set<String>): Boolean {
    if (method != "GET" || '#' in url || url.any { it <= ' ' || it == '\\' }) return false
    val target = url.substringBefore('?')
    if (!target.startsWith(BILI_API_ORIGIN)) return false
    val path = target.removePrefix(BILI_API_ORIGIN)
    return path == BILI_NAV_PATH || path in allowedPaths
}

internal fun isBiliRiskHttpStatus(status: Int): Boolean = status == 412 || status == 429

internal fun isBiliRiskPayload(code: Int?, voucher: String?): Boolean =
    code == -352 || code == -412 || code == -509 || !voucher.isNullOrBlank()

internal fun isBiliExpiredPayload(
    code: Int?,
    loggedIn: Boolean?,
    accountMid: Long?,
    expectedMid: Long
): Boolean =
    code == -101 || (code == 0 && (loggedIn == false || (loggedIn == true && accountMid != null && accountMid != expectedMid)))

internal fun isBiliOfficialLoginCallbackUrl(raw: String?): Boolean {
    if (raw.isNullOrEmpty()) return false
    if (raw.any { it <= ' ' || it == '\\' }) return false
    return BILI_LOGIN_CALLBACK_PREFIXES.any { raw.startsWith(it) }
}

internal fun isBiliOfficialHttpsUrl(raw: String?): Boolean {
    if (raw.isNullOrBlank()) return false
    if (raw.any { it == '\\' || it.code < 0x20 || it.code == 0x7F }) return false
    val trimmed = raw.trim()
    if (!trimmed.startsWith("https://", ignoreCase = true)) return false
    val rest = trimmed.substring(8)
    val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
    if (authority.isEmpty() || '@' in authority || authority.any { it.isWhitespace() }) return false
    val colonIndex = authority.indexOf(':')
    val host: String
    if (colonIndex >= 0) {
        host = authority.substring(0, colonIndex).lowercase()
        val port = authority.substring(colonIndex + 1).toIntOrNull() ?: return false
        if (port != 443) return false
    } else {
        host = authority.lowercase()
    }
    if (host.isEmpty() || host.startsWith('.') || host.endsWith('.') || ".." in host) return false
    if (host.any { it !in 'a'..'z' && it !in '0'..'9' && it != '-' && it != '.' }) return false
    return host == "bilibili.com" || host.endsWith(".bilibili.com") ||
        host == "biligame.com" || host.endsWith(".biligame.com")
}

// SESSDATA 常含原始 %2C，解析查询参数时必须按字面拆解，禁止 URL 解码。
internal fun parseBiliEncodedQueryParams(
    rawUrl: String,
    sanitize: (String) -> String = String::trim
): Map<String, String> {
    val qIndex = rawUrl.indexOf('?')
    if (qIndex < 0 || qIndex + 1 >= rawUrl.length) return emptyMap()
    val query = rawUrl.substring(qIndex + 1).substringBefore('#')
    if (query.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (segment in query.split('&')) {
        if (segment.isEmpty()) continue
        val eq = segment.indexOf('=')
        if (eq <= 0) continue
        val key = sanitize(segment.substring(0, eq))
        val value = sanitize(segment.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun parseBiliSetCookieHeaders(
    setCookieHeaders: List<String>,
    sanitize: (String) -> String = String::trim
): Map<String, String> {
    if (setCookieHeaders.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (header in setCookieHeaders) {
        val pair = header.substringBefore(';')
        val eq = pair.indexOf('=')
        if (eq <= 0) continue
        val key = sanitize(pair.substring(0, eq))
        val value = sanitize(pair.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun parseBiliCookieHeader(
    rawCookieText: String,
    sanitize: (String) -> String = String::trim
): Map<String, String> {
    val cleaned = sanitize(rawCookieText)
        .removePrefix("Cookie:")
        .removePrefix("cookie:")
        .trim()
    if (cleaned.isEmpty()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (segment in cleaned.split(';')) {
        val eq = segment.indexOf('=')
        if (eq <= 0) continue
        val key = sanitize(segment.substring(0, eq))
        val value = sanitize(segment.substring(eq + 1))
        if (key.isNotEmpty() && value.isNotEmpty()) {
            result[key] = value
        }
    }
    return result
}

internal fun parseBiliStrictLoginFields(
    raw: String,
    separator: Char,
    allowedNames: Set<String>,
    maxLength: Int = 16_384
): Map<String, String>? {
    if (raw.length > maxLength || raw.any { it.isISOControl() }) return null
    val cookies = LinkedHashMap<String, String>()
    for (part in raw.split(separator)) {
        val name = part.substringBefore('=').trim()
        if (name !in allowedNames) continue
        val value = part.substringAfter('=', "").trim()
        if (cookies.put(name, value) != null) return null
    }
    return cookies
}
