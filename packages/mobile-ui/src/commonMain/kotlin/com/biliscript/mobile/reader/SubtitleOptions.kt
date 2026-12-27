package com.biliscript.mobile.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.chat.ChatFloatingMenu
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons

private val subtitleLanguages = listOf(
    BiliSegmentOption(false, "原文", "original"),
    BiliSegmentOption(true, "译文", "translated")
)

@Composable
internal fun SubtitleLanguageSwitch(
    translationAvailable: Boolean,
    showingTranslation: Boolean,
    enabled: Boolean,
    onToggle: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    if (translationAvailable) {
        ReaderSegments(
            options = subtitleLanguages,
            selected = showingTranslation,
            onSelect = { onToggle() },
            enabled = enabled,
            role = Role.RadioButton,
            modifier = Modifier.width(116.dp).testTag("subtitle_language_switch")
        )
    } else {
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(BiliScriptRadius.md))
                .clickable(enabled = enabled, role = Role.Button, onClick = onToggle)
                .testTag("subtitle_translation_toggle")
                .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = "翻译",
                style = MaterialTheme.typography.labelLarge,
                color = if (enabled) colors.tintedAccentText else colors.textFaint
            )
        }
    }
}

internal data class SubtitlePicker(
    val options: List<SettingsOption<String>>,
    val selected: String?,
    val enabled: Boolean,
    val onSelect: (String) -> Unit
) {
    val label get() = options.firstOrNull { it.value == selected }?.label
}

internal data class SubtitleMenuTags(
    val button: String = "subtitle_options_menu_button",
    val export: String = "subtitle_export_button",
    val share: String = "subtitle_share_summary"
)

private enum class SubtitleMenu { ACTIONS, TRACKS, TARGET }

@Composable
internal fun SubtitleOptionsMenu(
    enabled: Boolean,
    onExport: (() -> Unit)?,
    onCopy: (() -> Unit)?,
    onShare: (() -> Unit)?,
    target: SubtitlePicker?,
    tracks: SubtitlePicker? = null,
    exportEnabled: Boolean = true,
    tags: SubtitleMenuTags = SubtitleMenuTags(),
    onOpen: () -> Unit = {},
    extraItems: @Composable (dismiss: () -> Unit) -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    var menu by remember { mutableStateOf<SubtitleMenu?>(null) }
    fun dismiss() { menu = null }

    Box {
        BiliTouchIconButton(
            onClick = {
                onOpen()
                menu = SubtitleMenu.ACTIONS
            },
            contentDescription = "字幕选项",
            enabled = enabled,
            tint = colors.textSecondary,
            modifier = Modifier.testTag(tags.button)
        ) {
            Icon(
                imageVector = ReaderIcons.moreVert,
                contentDescription = null,
                modifier = Modifier.size(24.dp).rotate(90f)
            )
        }
        ChatFloatingMenu(
            expanded = menu == SubtitleMenu.ACTIONS,
            onDismissRequest = { if (menu == SubtitleMenu.ACTIONS) dismiss() },
            preferEndAligned = true,
            cornerRadius = if (colors.isEditorial) 14.dp else 18.dp
        ) {
            extraItems(::dismiss)
            if (onExport != null) {
                SubtitleMenuItem("导出字幕", ReaderIcons.download, tags.export, enabled = exportEnabled) {
                    dismiss()
                    onExport()
                }
            }
            if (onCopy != null) {
                SubtitleMenuItem("复制字幕和提示词", ReaderIcons.contentCopy, "subtitle_copy_summary") {
                    dismiss()
                    onCopy()
                }
            }
            if (onShare != null) {
                SubtitleMenuItem("发给其他 AI", ReaderIcons.share, tags.share) {
                    dismiss()
                    onShare()
                }
            }
            if (tracks != null) {
                SubtitleMenuItem(
                    "字幕轨 · ${tracks.label ?: "字幕轨"}",
                    ReaderIcons.tune,
                    "subtitle_track_picker",
                    enabled = tracks.enabled
                ) { menu = SubtitleMenu.TRACKS }
            }
            if (target != null) {
                SubtitleMenuItem(
                    target.label?.let { "译至 $it" } ?: "字幕翻译目标语言",
                    ReaderIcons.translate,
                    "subtitle_target_lang_picker",
                    enabled = target.enabled
                ) { menu = SubtitleMenu.TARGET }
            }
        }
    }
    if (menu == SubtitleMenu.TRACKS && tracks != null) {
        SingleChoicePickerDialog(
            title = "选择字幕轨道",
            picker = tracks,
            onDismiss = ::dismiss,
            dialogTestTag = "subtitle_track_picker_dialog",
            tagPrefix = "track-"
        )
    }
    if (menu == SubtitleMenu.TARGET && target != null) {
        SingleChoicePickerDialog(
            title = "字幕翻译目标语言",
            picker = target,
            onDismiss = ::dismiss,
            dialogTestTag = "subtitle_target_lang_dialog",
            tagPrefix = "translate-"
        )
    }
}

@Composable
private fun SubtitleMenuItem(
    label: String,
    icon: ImageVector,
    tag: String,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    DropdownMenuItem(
        text = { Text(label) },
        leadingIcon = { Icon(icon, contentDescription = null) },
        enabled = enabled,
        onClick = onClick,
        modifier = Modifier.testTag(tag)
    )
}

@Composable
private fun SingleChoicePickerDialog(
    title: String,
    picker: SubtitlePicker,
    onDismiss: () -> Unit,
    dialogTestTag: String,
    tagPrefix: String
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag(dialogTestTag),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = title,
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            BiliLazyColumn(
                compact = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 320.dp),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                items(picker.options, key = { it.value }) { option ->
                    val isSelected = option.value == picker.selected
                    val shape = RoundedCornerShape(BiliScriptRadius.md)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(shape)
                            .background(if (isSelected) colors.accentSoft else colors.surface2)
                            .testTag(tagPrefix + option.value)
                            .selectable(
                                enabled = picker.enabled,
                                selected = isSelected,
                                role = Role.RadioButton,
                                onClick = {
                                    onDismiss()
                                    picker.onSelect(option.value)
                                }
                            )
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = option.label,
                            style = BiliScriptTheme.typography.option(isSelected),
                            color = if (isSelected) colors.accent else colors.textPrimary
                        )
                        if (!option.description.isNullOrBlank()) {
                            Text(
                                text = option.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(
                text = "关闭",
                onClick = onDismiss
            )
        }
    )
}
