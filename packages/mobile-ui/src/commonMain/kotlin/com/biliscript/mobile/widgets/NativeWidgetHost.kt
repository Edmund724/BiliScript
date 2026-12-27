package com.biliscript.mobile.widgets

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf

internal interface NativeWidgetHost {
    suspend fun parse(kind: NativeWidgetKind, rawSource: String): NativeWidgetResult

    fun formatChartValue(value: Double): String = value.toString().removeSuffix(".0")

    @Composable
    fun ankiActions(data: NativeCardsData, videoTitle: String): AnkiActions? = null
}

internal val LocalWidgetHost = staticCompositionLocalOf<NativeWidgetHost?> { null }

internal enum class AnkiAction { SHARE, SAVE }

internal data class AnkiActions(
    val busy: AnkiAction?,
    val notice: String?,
    val error: Boolean,
    val share: () -> Unit,
    val save: () -> Unit
)
