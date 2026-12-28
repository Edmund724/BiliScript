package com.biliscript.mobile.settings

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll

private fun settingsSectionIcon(section: SettingsSection): ImageVector = when (section) {
    SettingsSection.AI_PROVIDERS -> ReaderIcons.autoAwesome
    SettingsSection.SUBTITLE_RECOGNITION -> ReaderIcons.graphicEq
    SettingsSection.APPEARANCE -> ReaderIcons.palette
    SettingsSection.OVERVIEW_CHAT -> ReaderIcons.forum
    SettingsSection.SUBTITLE -> ReaderIcons.subtitles
    SettingsSection.STORAGE -> ReaderIcons.storage
    SettingsSection.TRANSFER -> ReaderIcons.qrCodeScanner
    SettingsSection.FEEDBACK -> ReaderIcons.help
    SettingsSection.ABOUT -> ReaderIcons.info
}

@Composable
internal fun SettingsRootView(
    statuses: SettingsSectionStatuses,
    scrollState: ScrollState,
    topOverlayPadding: Dp,
    onOpenSection: (SettingsSection) -> Unit,
    modifier: Modifier = Modifier,
    availableSections: Collection<SettingsSection> = SettingsSection.entries,
    sectionSubtitles: Map<SettingsSection, String> = emptyMap()
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .biliVerticalScroll(scrollState)
            .navigationBarsPadding()
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = topOverlayPadding + BiliScriptSpacing.group,
                bottom = BiliScriptSpacing.group
            )
            .testTag("settings_root_view"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        SettingsCategory.entries.forEach { category ->
            val sections = SettingsSection.forCategory(category, availableSections)
            if (sections.isEmpty()) return@forEach
            SettingsGroupCard(
                title = category.title,
                contentPadding = PaddingValues(0.dp)
            ) {
                sections.forEachIndexed { index, section ->
                    if (index > 0) {
                        SettingsRowDivider()
                    }
                    SettingsEntryRow(
                        icon = settingsSectionIcon(section),
                        title = section.title,
                        subtitle = sectionSubtitles[section] ?: section.subtitle,
                        statusText = statuses.forSection(section),
                        onClick = { onOpenSection(section) },
                        testTag = "settings_entry_${section.wireKey}"
                    )
                }
            }
        }
    }
}

@Composable
internal fun SettingsMasterRail(
    selected: SettingsSection,
    onSelect: (SettingsSection) -> Unit,
    modifier: Modifier = Modifier,
    availableSections: Collection<SettingsSection> = SettingsSection.entries
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .background(colors.card)
            .biliVerticalScroll()
            .navigationBarsPadding()
            .padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        SettingsCategory.entries.forEach { category ->
            val sections = SettingsSection.forCategory(category, availableSections)
            if (sections.isEmpty()) return@forEach
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                Text(
                    text = category.title,
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(
                        horizontal = BiliScriptSpacing.item,
                        vertical = BiliScriptSpacing.detail
                    )
                )
                sections.forEach { section ->
                    val isSelected = section == selected
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                            .background(if (isSelected) colors.accentSoft else Color.Transparent)
                            .testTag("settings_entry_${section.wireKey}")
                            .selectable(
                                selected = isSelected,
                                role = Role.Tab,
                                onClick = { onSelect(section) }
                            )
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        Icon(
                            imageVector = settingsSectionIcon(section),
                            contentDescription = null,
                            tint = if (isSelected) colors.tintedAccentText else colors.textSecondary,
                            modifier = Modifier.size(18.dp)
                        )
                        Text(
                            text = section.title,
                            style = BiliScriptTheme.typography.actionLabel(isSelected),
                            color = if (isSelected) colors.tintedAccentText else colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
