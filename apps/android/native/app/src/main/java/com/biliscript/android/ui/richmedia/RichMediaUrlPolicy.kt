package com.biliscript.android.ui.richmedia

import android.net.Uri

object RichMediaUrlPolicy {
    const val ALLOWED_HOST = "appassets.androidplatform.net"
    const val ALLOWED_PATH_PREFIX = "/assets/rich-media/"
    const val ENTRY_URL = "https://appassets.androidplatform.net/assets/rich-media/index.html"

    fun isAllowedLocalAsset(uri: Uri?): Boolean {
        if (uri == null) return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "https") return false
        val host = uri.host?.lowercase() ?: return false
        if (host != ALLOWED_HOST) return false
        if (uri.port != -1) return false
        if (uri.userInfo != null) return false

        val encodedPath = uri.encodedPath ?: return false
        if (!encodedPath.startsWith(ALLOWED_PATH_PREFIX)) return false
        val remainder = encodedPath.removePrefix(ALLOWED_PATH_PREFIX)
        if (remainder.isEmpty()) return false

        val lowerEncoded = encodedPath.lowercase()
        if (
            lowerEncoded.contains("..") ||
            lowerEncoded.contains("\\") ||
            lowerEncoded.contains("%2e") ||
            lowerEncoded.contains("%2f") ||
            lowerEncoded.contains("%5c")
        ) {
            return false
        }
        return true
    }

    fun isAllowedLocalAsset(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val trimmed = url.trim()
        if (trimmed != url) return false
        return isAllowedLocalAsset(Uri.parse(trimmed))
    }

    fun isAllowedInitialNavigation(uri: Uri?): Boolean {
        if (uri == null) return false
        if (uri.toString().equals("about:blank", ignoreCase = true)) return true
        return isAllowedLocalAsset(uri)
    }

    fun isAllowedInitialNavigation(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val trimmed = url.trim()
        if (trimmed.equals("about:blank", ignoreCase = true)) return true
        return isAllowedLocalAsset(trimmed)
    }
}
