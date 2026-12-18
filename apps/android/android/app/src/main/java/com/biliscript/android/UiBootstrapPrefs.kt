package com.biliscript.android

import android.content.ComponentName
import android.content.Context
import org.json.JSONObject

internal enum class VideoOpenMode(val label: String) {
    READER("应用内打开"), COPY("复制字幕和提示词"), SHARE("转发到 AI App")
}

internal enum class VideoDelivery(val label: String) {
    SEND("直接分享"), PASTE("复制并打开")
}

internal data class VideoTarget(val component: ComponentName, val certificate: String)

internal data class VideoOpening(
    val mode: VideoOpenMode = VideoOpenMode.SHARE,
    val delivery: VideoDelivery = VideoDelivery.SEND,
    val target: VideoTarget? = null
)

internal data class UiBootstrapState(
    val readerTheme: String = "system",
    val readerPalette: String = "flyme",
    val onboarded: Boolean = false
)

internal class UiBootstrapPrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun read(): UiBootstrapState = UiBootstrapState(
        readerTheme = normalizeTheme(prefs.getString(KEY_THEME, "system")),
        readerPalette = normalizePalette(prefs.getString(KEY_PALETTE, "flyme")),
        onboarded = prefs.getBoolean(KEY_ONBOARDED, false)
    )

    fun readHomeBookshelfView(): Boolean = prefs.getBoolean(KEY_HOME_BOOKSHELF_VIEW, true)

    fun readVideoOpening(): VideoOpening? {
        val mode = prefs.getString("videoOpenMode", null) ?: return null
        val delivery = prefs.getString("videoDelivery", null)
        val component = prefs.getString("videoTarget", null)?.let(ComponentName::unflattenFromString)
        val certificate = prefs.getString("videoTargetCertificate", null)
        return VideoOpening(
            mode = VideoOpenMode.entries.firstOrNull { it.name == mode } ?: VideoOpenMode.SHARE,
            delivery = VideoDelivery.entries.firstOrNull { it.name == delivery } ?: VideoDelivery.SEND,
            target = if (component != null && certificate != null) VideoTarget(component, certificate) else null
        )
    }

    fun writeVideoOpening(value: VideoOpening) {
        prefs.edit()
            .putString("videoOpenMode", value.mode.name)
            .putString("videoDelivery", value.delivery.name)
            .putString("videoTarget", value.target?.component?.flattenToString())
            .putString("videoTargetCertificate", value.target?.certificate)
            .apply()
    }

    fun writeHomeBookshelfView(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_HOME_BOOKSHELF_VIEW, enabled).apply()
    }

    fun syncFromSettingsJson(json: String) {
        val obj = runCatching { JSONObject(json) }.getOrNull() ?: return
        syncFromSettings(obj)
    }

    fun syncFromSettings(settings: JSONObject) {
        val editor = prefs.edit()
        var changed = false
        if (settings.has("readerTheme")) {
            editor.putString(KEY_THEME, normalizeTheme(settings.optString("readerTheme")))
            changed = true
        }
        if (settings.has("readerPalette")) {
            editor.putString(KEY_PALETTE, normalizePalette(settings.optString("readerPalette")))
            changed = true
        }
        if (settings.has("onboarded")) {
            val flag = settings.opt("onboarded")
            if (flag is Boolean) {
                editor.putBoolean(KEY_ONBOARDED, flag)
                changed = true
            }
        }
        if (changed) editor.apply()
    }

    private fun normalizeTheme(value: String?): String = when (value) {
        "light", "dark", "system" -> value
        else -> "system"
    }

    private fun normalizePalette(value: String?): String = when (value) {
        "editorial" -> "editorial"
        else -> "flyme"
    }

    companion object {
        const val PREFS_NAME = "biliscript_ui_bootstrap"
        private const val KEY_THEME = "readerTheme"
        private const val KEY_PALETTE = "readerPalette"
        private const val KEY_ONBOARDED = "onboarded"
        private const val KEY_HOME_BOOKSHELF_VIEW = "homeBookshelfView"
    }
}
