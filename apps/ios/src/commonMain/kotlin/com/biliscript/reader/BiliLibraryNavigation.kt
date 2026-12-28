package com.biliscript.reader

internal enum class LibraryPage(val title: String, val official: String) {
    HISTORY("观看历史", "https://www.bilibili.com/account/history"),
    FAVORITES("收藏与订阅", "https://space.bilibili.com/"),
    LATER("稍后再看", "https://www.bilibili.com/watchlater/")
}

private enum class Destination { LIST, ACCOUNT, VIDEO }

private val officialPage = Regex("""https://(www|m|space|passport|account)\.bilibili\.com(/[^\\]*)?""")

private fun destination(address: String?): Destination? {
    val page = address?.substringBefore('?')?.substringBefore('#') ?: return null
    val (host, path) = officialPage.matchEntire(page)?.destructured ?: return null
    return when (host) {
        "space" -> Destination.LIST
        "account", "passport" -> Destination.ACCOUNT
        else -> when {
            path.trimEnd('/') in listOf("", "/watchlater", "/history", "/account/history") ||
                path.startsWith("/space/") -> Destination.LIST
            path.startsWith("/video/") || path.startsWith("/medialist/play/") ||
                path.startsWith("/list/") -> Destination.VIDEO
            else -> null
        }
    }
}

internal sealed interface LibraryRoute {
    data object Allow : LibraryRoute
    data object Cancel : LibraryRoute
    data class Selected(val link: String) : LibraryRoute
}

internal class BiliLibraryNavigation(private val normalizeLink: (String) -> String?) {
    private var closed = false

    fun close() { closed = true }

    fun acceptsDocument(url: String?): Boolean = !closed && when (destination(url)) {
        Destination.LIST, Destination.ACCOUNT -> true
        else -> false
    }

    fun route(
        url: String?, method: String?, source: String?, mainSource: Boolean, mainTarget: Boolean?, linkActivated: Boolean
    ): LibraryRoute {
        if (closed || url == null) return LibraryRoute.Cancel
        val target = destination(url) ?: return LibraryRoute.Cancel
        if (target == Destination.VIDEO) {
            // targetFrame 为空的链接请求新窗口。只接收直接点选的视频，不创建新窗口。
            if (!linkActivated || !mainSource || mainTarget == false || method != "GET" ||
                destination(source) != Destination.LIST) return LibraryRoute.Cancel
            val link = normalizeLink(url) ?: return LibraryRoute.Cancel
            close()
            return LibraryRoute.Selected(link)
        }
        if (mainTarget == null || mainTarget && !mainSource && source != null) return LibraryRoute.Cancel
        if (method == "GET" || method == "POST" && target == Destination.ACCOUNT) return LibraryRoute.Allow
        return LibraryRoute.Cancel
    }
}
