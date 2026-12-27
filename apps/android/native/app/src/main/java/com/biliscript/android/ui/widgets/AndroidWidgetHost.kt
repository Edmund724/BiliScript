package com.biliscript.android.ui.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.ReaderApplication
import com.biliscript.mobile.widgets.AnkiActions
import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeWidgetHost
import com.biliscript.mobile.widgets.NativeWidgetKind
import com.biliscript.mobile.widgets.NativeWidgetResult
import java.math.BigDecimal

@Composable
internal fun rememberAndroidWidgetHost(): NativeWidgetHost {
    val app = LocalContext.current.applicationContext
    return remember(app) { AndroidWidgetHost(app) }
}

private class AndroidWidgetHost(private val app: Context) : NativeWidgetHost {
    override suspend fun parse(kind: NativeWidgetKind, rawSource: String): NativeWidgetResult =
        (app as ReaderApplication).reader.parseNativeWidgetBlock(kind, rawSource)

    override fun formatChartValue(value: Double): String {
        val number = BigDecimal.valueOf(value).stripTrailingZeros()
        return if (number.scale() in -8..8) number.toPlainString() else number.toString()
    }

    @Composable
    override fun ankiActions(data: NativeCardsData, videoTitle: String): AnkiActions =
        rememberAndroidAnkiActions(data, videoTitle)
}
