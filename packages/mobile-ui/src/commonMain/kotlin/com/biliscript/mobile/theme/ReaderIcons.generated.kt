package com.biliscript.mobile.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

// Google Material Symbols 10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7, Apache-2.0
internal object ReaderIcons {
    val search by lazy { symbol("search", "M784,840L532,588Q502,612 463,626Q424,640 380,640Q271,640 195.5,564.5Q120,489 120,380Q120,271 195.5,195.5Q271,120 380,120Q489,120 564.5,195.5Q640,271 640,380Q640,424 626,463Q612,502 588,532L840,784L784,840ZM380,560Q455,560 507.5,507.5Q560,455 560,380Q560,305 507.5,252.5Q455,200 380,200Q305,200 252.5,252.5Q200,305 200,380Q200,455 252.5,507.5Q305,560 380,560Z") }
    val close by lazy { symbol("close", "M256,760L200,704L424,480L200,256L256,200L480,424L704,200L760,256L536,480L760,704L704,760L480,536L256,760Z") }
    val keyboardArrowUp by lazy { symbol("keyboard_arrow_up", "M480,432L296,616L240,560L480,320L720,560L664,616L480,432Z") }
    val keyboardArrowDown by lazy { symbol("keyboard_arrow_down", "M480,616L240,376L296,320L480,504L664,320L720,376L480,616Z") }

    private fun symbol(name: String, data: String) =
        ImageVector.Builder(name, 24.dp, 24.dp, 960f, 960f)
            .addPath(PathParser().parsePathString(data).toNodes(), fill = SolidColor(Color.Black))
            .build()
}
