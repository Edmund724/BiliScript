package com.biliscript.mobile.core

internal enum class BiliLibraryPage(val key: String, val title: String, val official: String) {
    HISTORY("history", "观看历史", "https://www.bilibili.com/account/history"),
    FAVORITES("space", "收藏与订阅", "https://space.bilibili.com/"),
    LATER("watchlater", "稍后再看", "https://www.bilibili.com/watchlater/");

    companion object {
        fun fromKey(key: String?): BiliLibraryPage? = entries.firstOrNull { it.key == key }
    }
}

internal enum class BiliLibraryDestination {
    LIST,
    ACCOUNT,
    VIDEO
}

private val BILI_OFFICIAL_LIBRARY_PAGE = Regex("""https://(www|m|space|passport|account)\.bilibili\.com(/[^\\]*)?""")
private val BILI_LOGIN_ALLOWED_HOSTS = setOf(
    "passport.bilibili.com",
    "account.bilibili.com",
    "passport.biligame.com",
    "www.bilibili.com",
    "m.bilibili.com",
    "space.bilibili.com"
)

internal fun classifyBiliLibraryUrl(address: String?): BiliLibraryDestination? {
    val page = address?.substringBefore('?')?.substringBefore('#') ?: return null
    val (host, path) = BILI_OFFICIAL_LIBRARY_PAGE.matchEntire(page)?.destructured ?: return null
    return when (host) {
        "space" -> BiliLibraryDestination.LIST
        "account", "passport" -> BiliLibraryDestination.ACCOUNT
        else -> when {
            path.trimEnd('/') in listOf("", "/watchlater", "/history", "/account/history") ||
                path.startsWith("/space/") -> BiliLibraryDestination.LIST
            path.startsWith("/video/") || path.startsWith("/medialist/play/") ||
                path.startsWith("/list/") -> BiliLibraryDestination.VIDEO
            else -> null
        }
    }
}

internal fun isBiliLibraryDocumentUrl(address: String?): Boolean =
    when (classifyBiliLibraryUrl(address)) {
        BiliLibraryDestination.LIST, BiliLibraryDestination.ACCOUNT -> true
        else -> false
    }

internal fun isBiliLoginAllowedUrl(address: String?): Boolean {
    if (address.isNullOrEmpty() || address.any { it <= ' ' || it == '\\' }) return false
    if (!address.startsWith("https://")) return false
    val authority = address.substring(8).substringBefore('/').substringBefore('?').substringBefore('#')
    return authority in BILI_LOGIN_ALLOWED_HOSTS
}
