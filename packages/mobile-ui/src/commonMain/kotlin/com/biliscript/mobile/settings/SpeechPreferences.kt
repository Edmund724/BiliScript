package com.biliscript.mobile.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.ControlTouchMin
import com.biliscript.mobile.theme.ReaderIcons

internal const val SPEECH_PREVIEW_TEXT = "欢迎使用文摘。这是当前的朗读音色。"
internal val speechRates = listOf(.5, .75, 1.0, 1.25, 1.5, 1.75, 2.0)
internal val speechVolumes = (1..10).map { it / 10.0 }

@Immutable
internal data class SpeechProvider(
    val id: String,
    val kind: String,
    val name: String,
    val address: String,
    val voice: String,
    val quota: String,
    val hasKey: Boolean,
    val uploadNotice: String = "朗读文字会发送给所选平台。开启自动朗读后，新回复也会自动发送，可能产生费用。",
    val normalizeNumbers: Boolean = false,
    val desktopOnly: Boolean = false,
    val instructions: String = ""
)

@Immutable
internal data class SpeechPreset(val kind: String, val name: String, val quota: String)

@Composable
internal fun SystemVoicePicker(
    selected: String,
    options: List<SettingsOption<String>>,
    loading: Boolean,
    notice: String?,
    onSelect: (String) -> Unit,
    onInstall: (() -> Unit)? = null
) {
    val chosen = options.firstOrNull { it.value == selected } ?: options.firstOrNull()
    SettingsPickerRow(
        "系统音色", options, chosen?.value.orEmpty(), onSelect,
        valueBelowTitle = chosen?.label ?: if (loading) "正在读取音色…" else "不可用",
        subtitle = chosen?.description,
        enabled = options.size > 1,
        testTag = "tts_voice",
        searchKey = "tts.voice"
    )
    notice?.let {
        Text(it, style = MaterialTheme.typography.bodySmall, color = BiliScriptTheme.colors.warn)
    }
    if (onInstall != null) {
        BiliSecondaryButton(text = "下载语音包", onClick = onInstall)
    }
}

@Composable
internal fun SpeechSettingsError(message: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    SettingsGroupCard(title = "语音合成", modifier = modifier) {
        Text(message, style = MaterialTheme.typography.bodyMedium, color = BiliScriptTheme.colors.danger)
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        BiliSecondaryButton(text = "重试", onClick = onRetry)
    }
}

@Composable
internal fun SpeechPreferences(
    rows: List<SpeechProvider>,
    presets: List<SpeechPreset>,
    active: String,
    rate: Double,
    volume: Double,
    playing: Boolean,
    busy: Boolean,
    error: String,
    onRetry: () -> Unit,
    onAdd: (kind: String) -> Unit,
    onEdit: (index: Int) -> Unit,
    onDelete: (id: String) -> Unit,
    onProviderChange: (String) -> Unit,
    onRateChange: (Double) -> Unit,
    onVolumeChange: (Double) -> Unit,
    onTogglePreview: () -> Unit,
    modifier: Modifier = Modifier,
    systemVoices: @Composable () -> Unit
) {
    var adding by remember { mutableStateOf(false) }
    val selected = rows.firstOrNull { it.id == active }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_tts"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        if (error.isNotBlank()) {
            SpeechSettingsError(error, onRetry)
        }
        ProviderGroup(
            title = "朗读平台",
            items = rows,
            emptyHint = "添加朗读平台后，可在概览、字幕和对话中使用云端音色朗读。",
            addLabel = "添加平台",
            onAdd = { adding = true },
            addModifier = Modifier.testTag("tts_add").settingsSearchAnchor("tts.addProvider"),
            addEnabled = !busy,
            addMinHeight = ControlTouchMin
        ) { index, row ->
            SpeechProviderRow(
                row = row,
                isActive = row.id == active,
                enabled = !busy,
                onEdit = { onEdit(index) },
                onDelete = { onDelete(row.id) }
            )
        }
        SpeechPlaybackSettings(
            rate = rate, volume = volume, playing = playing,
            onRateChange = onRateChange, onVolumeChange = onVolumeChange,
            onTogglePreview = onTogglePreview, selected = selected, busy = busy
        ) {
            SettingsPickerRow(
                title = "默认朗读平台",
                options = listOf(SettingsOption("", "系统语音")) + rows.filterNot { it.desktopOnly }.map { row ->
                    SettingsOption(
                        value = row.id,
                        label = row.name,
                        description = row.quota,
                        leadingIcon = { ProviderLogo(row.kind) }
                    )
                },
                selected = active,
                onSelect = onProviderChange,
                enabled = !busy,
                testTag = "tts_active",
                searchKey = "tts.platform"
            )
            if (selected == null) {
                SettingsDivider()
                systemVoices()
            }
        }
    }
    if (adding) SettingsOptionPickerDialog(
        "添加朗读平台",
        presets.map {
            SettingsOption(
                value = it.kind,
                label = it.name,
                description = it.quota,
                leadingIcon = { ProviderLogo(it.kind) }
            )
        },
        "", { kind ->
            adding = false
            onAdd(kind)
        }, { adding = false }
    )
}

@Composable
internal fun SpeechPlaybackSettings(
    rate: Double,
    volume: Double,
    playing: Boolean,
    onRateChange: (Double) -> Unit,
    onVolumeChange: (Double) -> Unit,
    onTogglePreview: () -> Unit,
    selected: SpeechProvider? = null,
    busy: Boolean = false,
    voicePicker: @Composable () -> Unit
) {
    SettingsGroupCard(title = "朗读设置") {
        voicePicker()
        SettingsDivider()
        SettingsPickerRow(
            title = "语速",
            options = speechRates.map { SettingsOption(it, "$it×") },
            selected = rate,
            onSelect = onRateChange,
            enabled = !busy,
            testTag = "tts_rate",
            searchKey = "tts.rate"
        )
        SettingsDivider()
        SettingsPickerRow(
            title = "音量",
            options = speechVolumes.mapIndexed { index, value -> SettingsOption(value, "${(index + 1) * 10}%") },
            selected = volume,
            onSelect = onVolumeChange,
            enabled = !busy,
            testTag = "tts_volume",
            searchKey = "tts.volume"
        )
        SettingsDivider()
        SettingsEntryRow(
            icon = if (playing) ReaderIcons.stopCircle else ReaderIcons.volumeUp,
            title = if (playing) "停止试听" else "试听",
            subtitle = selected?.let { it.uploadNotice + it.quota }
                ?: "联网音色可能将朗读文字发送给系统语音引擎服务商。",
            onClick = onTogglePreview,
            enabled = !busy,
            testTag = "tts_preview",
            searchKey = "tts.preview"
        )
    }
}

@Composable
private fun SpeechProviderRow(
    row: SpeechProvider,
    isActive: Boolean,
    enabled: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    val name = row.name.ifBlank { row.id }
    val summary = listOfNotNull(
        row.voice.takeIf { it.isNotBlank() } ?: if (row.kind == "openai") "自动音色" else null,
        when {
            row.desktopOnly -> null
            row.hasKey -> "已配置密钥"
            else -> "未配置密钥"
        }
    ).joinToString(" · ")
    var confirmDelete by remember(row.id) { mutableStateOf(false) }

    ProviderRow(
        name = name,
        host = row.address,
        presetId = row.kind,
        summary = summary,
        missingKey = row.desktopOnly || (!row.hasKey && row.kind != "openai"),
        modifier = Modifier
            .testTag("tts_row_${row.id}")
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = "编辑 $name", onClick = onEdit),
        badge = {
            if (row.desktopOnly) {
                BiliStatusDot(
                    label = "仅桌面扩展可用",
                    tone = BiliStatusTone.WARN,
                    modifier = Modifier.testTag("tts_desktop_only_${row.id}")
                )
            } else if (isActive) {
                BiliStatusDot(
                    label = "使用中",
                    tone = BiliStatusTone.ACCENT,
                    modifier = Modifier.testTag("tts_active_badge_${row.id}")
                )
            }
        }
    ) {
        ProviderMenu(
            name = name,
            editTag = "tts_edit_${row.id}",
            deleteTag = "tts_delete_${row.id}",
            onEdit = onEdit,
            onRequestDelete = { confirmDelete = true },
            enabled = enabled
        )
    }
    if (confirmDelete) BiliConfirmDialog(
        title = "删除朗读平台「$name」？",
        message = "将移除平台和独立保存的密钥。若正在使用，将切回系统语音。",
        confirmLabel = "删除",
        destructive = true,
        onConfirm = {
            confirmDelete = false
            onDelete()
        },
        onDismiss = { confirmDelete = false }
    )
}
