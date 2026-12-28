package com.biliscript.mobile.reader

// 概览与对话共用一个面板，任务回跳仍需区分定位目标。
internal enum class ReaderDestination(val route: String, val tab: String = route) {
    SUBTITLES(READER_TAB_SUBTITLES),
    CHAT(READER_TAB_CHAT),
    OVERVIEW("overview", READER_TAB_CHAT);

    companion object {
        fun fromRoute(route: String?): ReaderDestination = entries.firstOrNull { it.route == route } ?: SUBTITLES
    }
}
