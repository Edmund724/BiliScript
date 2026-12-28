package com.biliscript.reader

import com.biliscript.mobile.core.BiliLibraryDestination
import com.biliscript.mobile.core.BiliLibraryPage
import com.biliscript.mobile.core.classifyBiliLibraryUrl
import com.biliscript.mobile.core.isBiliLibraryDocumentUrl

internal typealias LibraryPage = BiliLibraryPage

internal sealed interface LibraryRoute {
    data object Allow : LibraryRoute
    data object Cancel : LibraryRoute
    data class Selected(val link: String) : LibraryRoute
}

internal class BiliLibraryNavigation(private val normalizeLink: (String) -> String?) {
    private var closed = false

    fun close() { closed = true }

    fun acceptsDocument(url: String?): Boolean = !closed && isBiliLibraryDocumentUrl(url)

    fun route(
        url: String?, method: String?, source: String?, mainSource: Boolean, mainTarget: Boolean?, linkActivated: Boolean
    ): LibraryRoute {
        if (closed || url == null) return LibraryRoute.Cancel
        val target = classifyBiliLibraryUrl(url) ?: return LibraryRoute.Cancel
        if (target == BiliLibraryDestination.VIDEO) {
            // targetFrame 为空的链接请求新窗口。只接收直接点选的视频，不创建新窗口。
            if (!linkActivated || !mainSource || mainTarget == false || method != "GET" ||
                classifyBiliLibraryUrl(source) != BiliLibraryDestination.LIST
            ) {
                return LibraryRoute.Cancel
            }
            val link = normalizeLink(url) ?: return LibraryRoute.Cancel
            close()
            return LibraryRoute.Selected(link)
        }
        if (mainTarget == null || mainTarget && !mainSource && source != null) return LibraryRoute.Cancel
        if (method == "GET" || method == "POST" && target == BiliLibraryDestination.ACCOUNT) return LibraryRoute.Allow
        return LibraryRoute.Cancel
    }
}
