package com.biliscript.mobile.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliSlider
import com.biliscript.mobile.theme.ReaderFontScale
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import com.biliscript.mobile.theme.readerPaletteOptions
import com.biliscript.mobile.theme.readingPreviewStyle
import com.biliscript.mobile.theme.tabularNumberStyle
import kotlin.math.roundToInt

@Composable
internal fun AppearancePreferences(
    settings: MobileSettings,
    onModeChange: (ReaderThemeMode) -> Unit,
    onPaletteChange: (ReaderPalette) -> Unit,
    onScaleChange: (Int) -> Unit,
    modifier: Modifier = Modifier,
    readingFont: @Composable () -> Unit = {},
    additionalSettings: @Composable () -> Unit = {}
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_appearance"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        ThemeSettings(
            mode = settings.readerTheme,
            palette = settings.readerPalette,
            onModeChange = onModeChange,
            onPaletteChange = onPaletteChange
        )
        readingFont()
        ReadingScaleSettings(
            percent = settings.readerFontSizeScale,
            onChange = onScaleChange
        )
        additionalSettings()
    }
}

@Composable
internal fun ThemeSettings(
    mode: ReaderThemeMode,
    palette: ReaderPalette,
    onModeChange: (ReaderThemeMode) -> Unit,
    onPaletteChange: (ReaderPalette) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    SettingsGroupCard(title = "主题与色板", modifier = modifier) {
        Text(
            text = "明暗模式",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val labelWidth = with(LocalDensity.current) { MaterialTheme.typography.labelLarge.fontSize.toDp() * 4 }
            val segmentWidth = (maxWidth - BiliScriptSpacing.detail * 2) / 3
            val systemLabel = if (labelWidth + BiliScriptSpacing.related * 2 <= segmentWidth) "跟随系统" else "系统"
            BiliSegmentedControl(
                options = listOf(
                    BiliSegmentOption(ReaderThemeMode.SYSTEM, systemLabel),
                    BiliSegmentOption(ReaderThemeMode.LIGHT, "浅色"),
                    BiliSegmentOption(ReaderThemeMode.DARK, "深色")
                ),
                selected = mode,
                onSelect = onModeChange,
                modifier = Modifier
                    .testTag("settings_theme_segment")
                    .settingsSearchAnchor("appearance.theme")
            )
        }

        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))

        Text(
            text = "外观色板",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        BiliSegmentedControl(
            options = readerPaletteOptions,
            selected = palette,
            onSelect = onPaletteChange,
            modifier = Modifier
                .testTag("settings_palette_segment")
                .settingsSearchAnchor("appearance.palette")
        )
    }
}

@Composable
internal fun ReadingScaleSettings(
    percent: Int,
    onChange: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    var localFontScale by remember { mutableIntStateOf(percent) }
    LaunchedEffect(percent) {
        localFontScale = percent
    }

    SettingsGroupCard(title = "阅读字号", modifier = modifier) {
        val scaleLabel = "阅读字号缩放"
        val canReset = localFontScale != ReaderFontScale.DEFAULT || percent != ReaderFontScale.DEFAULT
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .settingsSearchAnchor("appearance.fontSizeScale"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = scaleLabel,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                if (canReset) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
                            .clickable(role = Role.Button) {
                                localFontScale = ReaderFontScale.DEFAULT
                                onChange(ReaderFontScale.DEFAULT)
                            }
                            .padding(horizontal = BiliScriptSpacing.related)
                            .testTag("settings_font_scale_reset")
                    ) {
                        Text(
                            text = "重置",
                            style = MaterialTheme.typography.labelLarge,
                            color = colors.tintedAccentText
                        )
                    }
                }
                Text(
                    text = "$localFontScale%",
                    style = tabularNumberStyle(BiliScriptTheme.typography.strongTitle),
                    color = colors.tintedAccentText,
                    modifier = Modifier.testTag("settings_font_scale_value")
                )
            }
        }
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        Text(
            text = "打开视频后，点按字幕旁的时间即可跳到对应片段。",
            style = readingPreviewStyle(localFontScale),
            color = colors.textSecondary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("settings_font_scale_preview")
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        BiliSlider(
            value = localFontScale.toFloat(),
            onValueChange = { value ->
                localFontScale = value.roundToInt().coerceIn(ReaderFontScale.range)
            },
            onValueChangeFinished = {
                if (localFontScale != percent) {
                    onChange(localFontScale)
                }
            },
            valueRange = ReaderFontScale.range.first.toFloat()..ReaderFontScale.range.last.toFloat(),
            steps = 11,
            insetThumb = true,
            modifier = Modifier.testTag("settings_font_scale_slider").semantics {
                contentDescription = scaleLabel
                stateDescription = "$localFontScale%"
            }
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "${ReaderFontScale.range.first}%",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.textFaint
            )
            Text(
                text = "${ReaderFontScale.range.last}%",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = colors.textFaint
            )
        }
    }
}
