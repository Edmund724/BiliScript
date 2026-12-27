package com.biliscript.android.ui.theme

import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import com.biliscript.mobile.theme.BiliScriptTypography
import com.biliscript.mobile.theme.BiliType
import java.io.File

internal fun miSansReadingFamily(file: File): FontFamily {
    fun face(weight: FontWeight, axis: Int) = Font(
        file = file,
        weight = weight,
        variationSettings = FontVariation.Settings(FontVariation.weight(axis))
    )
    return FontFamily(
        face(BiliType.regular, 330),
        face(BiliType.emphasis, 380),
        face(BiliType.strong, 520)
    )
}

internal fun BiliScriptTypography.androidEmphasis() = material.copy(
    displayLargeEmphasized = material.displayLarge.copy(fontWeight = FontWeight.Bold),
    displayMediumEmphasized = material.displayMedium.copy(fontWeight = FontWeight.Bold),
    displaySmallEmphasized = material.displaySmall.copy(fontWeight = FontWeight.Bold),
    headlineLargeEmphasized = material.headlineLarge.copy(fontWeight = FontWeight.Bold),
    headlineMediumEmphasized = material.headlineMedium.copy(fontWeight = FontWeight.Bold),
    headlineSmallEmphasized = material.headlineSmall.copy(fontWeight = FontWeight.Bold),
    titleLargeEmphasized = material.titleLarge.copy(fontWeight = FontWeight.Bold),
    titleMediumEmphasized = strongTitle,
    titleSmallEmphasized = strongTitleSmall,
    bodyLargeEmphasized = emphasizedBody,
    bodyMediumEmphasized = emphasizedBodyMedium,
    bodySmallEmphasized = emphasizedCaption,
    labelLargeEmphasized = strongLabelLarge,
    labelMediumEmphasized = strongLabel,
    labelSmallEmphasized = material.labelSmall.copy(fontWeight = BiliType.strong)
)
