package com.biliscript.mobile.widgets

import kotlin.math.floor

internal enum class NativeWidgetKind(val wireName: String, val label: String) {
    CLIPS("clips", "精选片段"),
    QUIZ("quiz", "互动测验"),
    CARDS("cards", "知识闪卡"),
    CHART("chart", "交互图表"),
    FLOW("flow", "流程图解"),
    UI("ui", "交互卡片");

    companion object {
        fun fromFenceLanguage(language: String): NativeWidgetKind? =
            entries.firstOrNull { language == "biliscript-${it.wireName}" }
    }
}

internal fun formatPlayerClock(seconds: Double, withHours: Boolean? = null): String {
    val safe = if (seconds.isFinite() && seconds > 0.0) seconds else 0.0
    val total = floor(safe).toLong().coerceAtLeast(0L)
    val useHours = withHours ?: (total >= 3600L)
    val sec = (total % 60L).toString().padStart(2, '0')
    if (!useHours) {
        val min = (total / 60L).toString().padStart(2, '0')
        return "$min:$sec"
    }
    val hour = total / 3600L
    val min = ((total % 3600L) / 60L).toString().padStart(2, '0')
    return "$hour:$min:$sec"
}

internal fun formatClipRangeLabel(from: Double, to: Double): String {
    val safeFrom = if (from.isFinite() && from > 0.0) from else 0.0
    val safeTo = if (to.isFinite() && to > safeFrom) to else safeFrom
    val withHours = safeFrom >= 3600.0 || safeTo >= 3600.0
    return "${formatPlayerClock(safeFrom, withHours)} – ${formatPlayerClock(safeTo, withHours)}"
}

internal fun parseClockSeconds(text: String): Double? {
    val parts = text.trim().split(":")
    if (parts.size != 2 && parts.size != 3) return null
    val nums = parts.map { it.toLongOrNull() ?: return null }
    if (nums.any { it < 0L }) return null
    val three = nums.size == 3
    val hh = if (three) nums[0] else 0L
    val mm = if (three) nums[1] else nums[0]
    val ss = if (three) nums[2] else nums[1]
    if (ss >= 60L) return null
    if (three && (hh >= 24L || mm >= 60L)) return null
    return (hh * 3600L + mm * 60L + ss).toDouble()
}
