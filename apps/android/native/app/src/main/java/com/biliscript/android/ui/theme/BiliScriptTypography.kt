package com.biliscript.android.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.runtime.Immutable
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import java.io.File

internal object BiliType {
    val sans = FontFamily.SansSerif
    val serif = FontFamily.Serif
    val code = FontFamily.Monospace
    const val TABULAR_NUMBERS = "tnum"
    val regular = FontWeight.Normal
    val emphasis = FontWeight.Medium
    val strong = FontWeight.SemiBold
    val headingSpacing = (-0.015).em
    val mathScriptSize = 0.78.em
}

private class TypeScale(percent: Int) {
    private val factor = percent.coerceIn(ReaderFontScale.range) / 100f

    private fun scaled(value: Int, minimum: Int) = (value * factor).coerceAtLeast(minimum.toFloat()).sp

    fun style(
        size: Int,
        height: Int,
        minHeight: Int,
        weight: FontWeight = BiliType.regular,
        family: FontFamily = BiliType.sans,
        minSize: Int = 12,
        spacing: TextUnit = TextUnit.Unspecified
    ) = TextStyle(
        fontFamily = family,
        fontWeight = weight,
        fontSize = scaled(size, minSize),
        lineHeight = scaled(height, minHeight),
        letterSpacing = spacing
    )

    fun readingBody() = style(15, 23, 19)
}

internal fun readingPreviewStyle(percent: Int): TextStyle = TypeScale(percent).readingBody()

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

@Immutable
internal class BiliScriptTypography(palette: ReaderPalette, percent: Int) {
    private val scale = TypeScale(percent)
    private val headingFamily = if (palette == ReaderPalette.EDITORIAL) BiliType.serif else BiliType.sans

    private fun heading(size: Int, height: Int, minSize: Int, minHeight: Int) =
        scale.style(size, height, minHeight, BiliType.strong, headingFamily, minSize, BiliType.headingSpacing)

    val material = Typography(
        displayLarge = heading(32, 40, 24, 30),
        displayMedium = heading(28, 36, 22, 28),
        displaySmall = heading(24, 32, 19, 25),
        headlineLarge = heading(22, 30, 18, 24),
        headlineMedium = heading(20, 28, 16, 22),
        headlineSmall = heading(18, 25, 15, 21),
        titleLarge = heading(17, 24, 15, 21),
        titleMedium = scale.style(15, 22, 19, BiliType.emphasis, headingFamily, minSize = 13),
        titleSmall = scale.style(13, 19, 17, BiliType.emphasis, headingFamily),
        bodyLarge = scale.readingBody(),
        bodyMedium = scale.style(14, 21, 18),
        bodySmall = scale.style(12, 17, 16),
        labelLarge = scale.style(14, 20, 17, BiliType.emphasis),
        labelMedium = scale.style(12, 16, 16, BiliType.emphasis),
        labelSmall = scale.style(12, 16, 16, BiliType.emphasis, spacing = 0.04.em)
    ).run {
        copy(
            displayLargeEmphasized = displayLarge.copy(fontWeight = FontWeight.Bold),
            displayMediumEmphasized = displayMedium.copy(fontWeight = FontWeight.Bold),
            displaySmallEmphasized = displaySmall.copy(fontWeight = FontWeight.Bold),
            headlineLargeEmphasized = headlineLarge.copy(fontWeight = FontWeight.Bold),
            headlineMediumEmphasized = headlineMedium.copy(fontWeight = FontWeight.Bold),
            headlineSmallEmphasized = headlineSmall.copy(fontWeight = FontWeight.Bold),
            titleLargeEmphasized = titleLarge.copy(fontWeight = FontWeight.Bold),
            titleMediumEmphasized = titleMedium.copy(fontWeight = BiliType.strong),
            titleSmallEmphasized = titleSmall.copy(fontWeight = BiliType.strong),
            bodyLargeEmphasized = bodyLarge.copy(fontWeight = BiliType.emphasis),
            bodyMediumEmphasized = bodyMedium.copy(fontWeight = BiliType.emphasis),
            bodySmallEmphasized = bodySmall.copy(fontWeight = BiliType.emphasis),
            labelLargeEmphasized = labelLarge.copy(fontWeight = BiliType.strong),
            labelMediumEmphasized = labelMedium.copy(fontWeight = BiliType.strong),
            labelSmallEmphasized = labelSmall.copy(fontWeight = BiliType.strong)
        )
    }

    val brand = material.headlineSmall.copy(fontFamily = BiliType.sans)
    val quote = scale.style(15, 24, 19, family = headingFamily)
    val sectionLabel = scale.style(13, 20, 17, BiliType.strong, spacing = 0.02.em)
    val listTitle = scale.style(15, 20, 18, BiliType.strong, headingFamily)
    val listMetadata = scale.style(13, 18, 16)
    val supportingText = scale.style(13, 20, 17)
    val accountTitle = scale.style(16, 22, 19, BiliType.strong, headingFamily, minSize = 13)
    val strongTitle = material.titleMediumEmphasized
    val emphasizedBody = material.bodyLargeEmphasized
    val emphasizedBodyMedium = material.bodyMediumEmphasized
    val emphasizedCaption = material.bodySmallEmphasized
    val strongBody = material.bodyLarge.copy(fontWeight = BiliType.strong)
    val tableCell = tabularNumberStyle(material.bodyMedium)
    val tableHeader = tableCell.copy(fontWeight = BiliType.strong)
    val strongLabel = material.labelMediumEmphasized
    val strongLabelLarge = material.labelLargeEmphasized

    private val selectedTitle = material.titleSmallEmphasized
    private val selectedOption = material.bodyMedium.copy(fontWeight = BiliType.strong)
    private val plainLabel = material.labelLarge.copy(fontWeight = BiliType.regular)
    private val plainCompactLabel = material.labelMedium.copy(fontWeight = BiliType.regular)

    fun settingsOption(selected: Boolean) = if (selected) emphasizedBodyMedium else material.bodyMedium
    fun historyTitle(selected: Boolean) = if (selected) selectedTitle else material.titleSmall
    fun option(selected: Boolean) = if (selected) selectedOption else material.bodyMedium
    fun actionLabel(active: Boolean) = if (active) material.labelLarge else plainLabel
    fun compactOption(selected: Boolean) = if (selected) strongLabel else plainCompactLabel
    fun segment(active: Boolean, compact: Boolean) = when {
        compact -> if (active) strongLabel else material.labelMedium
        else -> if (active) strongLabelLarge else material.labelLarge
    }
}

internal fun tabularNumberStyle(base: TextStyle): TextStyle =
    base.copy(fontFeatureSettings = BiliType.TABULAR_NUMBERS)

internal fun tabularMonospaceStyle(base: TextStyle): TextStyle =
    tabularNumberStyle(codeTextStyle(base))

internal fun codeTextStyle(base: TextStyle): TextStyle =
    base.copy(fontFamily = BiliType.code)
