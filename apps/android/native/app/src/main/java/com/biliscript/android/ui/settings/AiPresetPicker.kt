package com.biliscript.android.ui.settings

import com.biliscript.mobile.settings.SettingsGroupCard
import com.biliscript.mobile.settings.SettingsRowDivider
import com.biliscript.mobile.settings.SettingsPickerChevronSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.model.ProviderItem
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.BiliLazyColumn
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.concentricRadius

private val quickPresetIds = listOf("modelscope", "deepseek", "moonshot", "minimax", "opencodego")
private const val FREE_SUFFIX = "（免费）"

private val ProviderItem.pickerName: String
    get() = when (id) {
        "custom" -> "自定义 HTTPS"
        "opencodego" -> "OpenCode Go"
        else -> name.removeSuffix(FREE_SUFFIX)
    }

@Composable
internal fun AiPresetPicker(
    presets: List<ProviderItem>,
    selectedId: String,
    enabled: Boolean,
    hasChanges: Boolean,
    onSelect: (ProviderItem) -> Unit
) {
    val byId = remember(presets) { presets.associateBy { it.id } }
    val quick = remember(byId) { quickPresetIds.mapNotNull(byId::get) }
    val custom = byId["custom"]
    val other = byId[selectedId]?.takeUnless { it == custom || it.id in quickPresetIds }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var pendingId by rememberSaveable { mutableStateOf<String?>(null) }

    fun choose(preset: ProviderItem) {
        expanded = false
        if (!enabled || preset.id == selectedId) return
        if (hasChanges) pendingId = preset.id else onSelect(preset)
    }

    SettingsGroupCard(
        title = "平台预设",
        contentPadding = PaddingValues(BiliScriptSpacing.related),
        trailing = {
            if (custom != null) {
                CustomPresetButton(custom, selectedId, enabled) { choose(custom) }
            }
        }
    ) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val label = MaterialTheme.typography.labelLarge
            val minWidth = with(LocalDensity.current) { label.fontSize.toDp() * 6.25f }
            val gap = BiliScriptSpacing.detail
            val columns = when {
                maxWidth >= minWidth * 3 + gap * 2 -> 3
                maxWidth >= minWidth * 2 + gap -> 2
                else -> 1
            }
            Column(verticalArrangement = Arrangement.spacedBy(gap)) {
                (quick + other).chunked(columns).forEach { row ->
                    Row(
                        modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Min),
                        horizontalArrangement = Arrangement.spacedBy(gap)
                    ) {
                        row.forEach { preset ->
                            PresetTile(
                                preset = preset,
                                selected = preset?.id == selectedId,
                                opensList = preset == other,
                                enabled = enabled,
                                modifier = Modifier.weight(1f).fillMaxHeight(),
                                onClick = {
                                    if (preset == null || preset == other) expanded = true else choose(preset)
                                }
                            )
                        }
                    }
                }
            }
        }
    }
    if (expanded) {
        AiPresetSheet(
            presets = quick + presets.filterNot { it.id in quickPresetIds || it == custom },
            custom = custom,
            selectedId = selectedId,
            onSelect = ::choose,
            onDismiss = { expanded = false }
        )
    }
    byId[pendingId]?.let { preset ->
        BiliConfirmDialog(
            title = "切换到 ${preset.pickerName}？",
            message = "切换平台会清除当前未保存的密钥、模型和其他配置。",
            confirmLabel = "切换平台",
            dismissLabel = "继续编辑",
            onConfirm = {
                pendingId = null
                onSelect(preset)
            },
            onDismiss = { pendingId = null }
        )
    }
}

@Composable
private fun PresetTile(
    preset: ProviderItem?,
    selected: Boolean,
    opensList: Boolean,
    enabled: Boolean,
    modifier: Modifier,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val radius = concentricRadius(colors.cardRadius, BiliScriptSpacing.related)
    val action = if (opensList) {
        Modifier.clickable(enabled = enabled, role = Role.Button, onClickLabel = "查看全部平台", onClick = onClick)
    } else {
        Modifier.selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
    }
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(radius))
            .background(if (selected) colors.accentSoft else Color.Transparent)
            .then(action)
            .heightIn(min = 76.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            modifier = Modifier.padding(vertical = BiliScriptSpacing.related),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            if (preset != null) {
                ProviderLogo(preset.id)
            } else {
                Icon(painterResource(R.drawable.ms_apps), null, Modifier.size(ProviderLogoSize), tint = colors.textSecondary)
            }
            Text(
                text = preset?.pickerName ?: "全部平台",
                style = MaterialTheme.typography.labelLarge,
                textAlign = TextAlign.Center,
                color = when {
                    !enabled -> colors.textFaint
                    selected -> colors.tintedAccentText
                    else -> colors.textPrimary
                }
            )
        }
        if (selected && opensList) {
            Icon(
                painterResource(R.drawable.ms_keyboard_arrow_down),
                contentDescription = null,
                tint = colors.tintedAccentText,
                modifier = Modifier.align(Alignment.TopEnd).padding(BiliScriptSpacing.detail).size(16.dp)
            )
        }
    }
}

@Composable
private fun CustomPresetButton(custom: ProviderItem, selectedId: String, enabled: Boolean, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    val selected = selectedId == custom.id
    Row(
        modifier = Modifier
            .selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = BiliScriptTouchMin),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Text(
            text = custom.pickerName,
            color = if (enabled) colors.tintedAccentText else colors.textFaint,
            style = MaterialTheme.typography.labelLarge
        )
        if (selected) Icon(painterResource(R.drawable.ms_check), null, Modifier.size(18.dp), tint = colors.tintedAccentText)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AiPresetSheet(
    presets: List<ProviderItem>,
    custom: ProviderItem?,
    selectedId: String,
    onSelect: (ProviderItem) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var query by rememberSaveable { mutableStateOf("") }
    val keyword = query.trim()
    val matches = presets.filter {
        it.name.contains(keyword, ignoreCase = true) || it.id.contains(keyword, ignoreCase = true) ||
            providerHost(it.baseUrl).contains(keyword, ignoreCase = true)
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded)
        ),
        containerColor = colors.canvas,
        contentColor = colors.textPrimary,
        scrimColor = colors.scrim,
        shape = RoundedCornerShape(topStart = BiliScriptRadius.panel, topEnd = BiliScriptRadius.panel)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f)
                .testTag("ai_preset_sheet")
                .padding(horizontal = BiliScriptSpacing.group),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "选择 AI 平台",
                    style = MaterialTheme.typography.titleLarge,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.weight(1f).padding(start = BiliScriptTouchMin)
                )
                BiliTouchIconButton(onClick = onDismiss, contentDescription = "关闭") {
                    Icon(painterResource(R.drawable.ms_close), null)
                }
            }
            BiliInputField(
                value = query,
                onValueChange = { query = it },
                placeholder = "搜索平台名称或域名",
                inputTestTag = "ai_preset_search",
                leading = { Icon(painterResource(R.drawable.ms_search), null, tint = colors.textSecondary) },
                trailing = if (query.isEmpty()) null else {
                    {
                        BiliTouchIconButton(onClick = { query = "" }, contentDescription = "清除搜索内容") {
                            Icon(painterResource(R.drawable.ms_close), null)
                        }
                    }
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                onKeyboardAction = { matches.singleOrNull()?.let(onSelect) }
            )
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                if (matches.isEmpty()) {
                    Text(
                        "未找到匹配的平台，请换个名称或域名。",
                        modifier = Modifier.padding(vertical = BiliScriptSpacing.group),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textSecondary
                    )
                } else {
                    BiliLazyColumn(
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(colors.cardRadius)).background(colors.card),
                        compact = true
                    ) {
                        itemsIndexed(matches, key = { _, item -> item.id }) { index, preset ->
                            if (index > 0) {
                                SettingsRowDivider(startIndent = BiliScriptSpacing.group + ProviderLogoSize + BiliScriptSpacing.item)
                            }
                            PresetOption(preset, preset.id == selectedId) { onSelect(preset) }
                        }
                    }
                }
            }
            if (custom != null) CustomPresetButton(custom, selectedId, enabled = true) { onSelect(custom) }
        }
    }
}

@Composable
private fun PresetOption(preset: ProviderItem, selected: Boolean, onClick: () -> Unit) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (selected) colors.accentSoft else Color.Transparent)
            .selectable(selected, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 54.dp)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.related),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ProviderLogo(preset.id)
        Text(
            preset.pickerName,
            modifier = Modifier.weight(1f),
            style = BiliScriptTheme.typography.emphasizedBody,
            color = if (selected) colors.tintedAccentText else colors.textPrimary
        )
        if (preset.name.endsWith(FREE_SUFFIX)) {
            Text("免费", style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
        }
        Icon(
            painterResource(R.drawable.ms_keyboard_arrow_right),
            contentDescription = null,
            tint = if (selected) colors.tintedAccentText else colors.textFaint,
            modifier = Modifier.size(SettingsPickerChevronSize)
        )
    }
}
