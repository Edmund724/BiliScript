package com.biliscript.android.ui.settings

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliMenuIconSize
import com.biliscript.android.ui.theme.BiliMenuTextIndent
import com.biliscript.android.ui.theme.BiliSegmentOption
import com.biliscript.android.ui.theme.BiliSegmentedControl
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliSeamlessTopBar
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliSwitch
import com.biliscript.android.ui.theme.performToggleFeedback
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliFormFieldColors
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.inputRadius
import com.biliscript.android.ui.theme.rememberBoundTextFieldState
import com.biliscript.android.ui.theme.tabularNumberStyle

@Composable
internal fun SettingsTopBar(
    title: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    backTestTag: String? = null,
    trailing: (@Composable () -> Unit)? = null
) {
    BiliSeamlessTopBar(
        title = title,
        modifier = modifier,
        leading = {
            BiliTouchIconButton(
                onClick = onBack,
                contentDescription = "返回",
                modifier = if (backTestTag != null) Modifier.testTag(backTestTag) else Modifier
            ) {
                Icon(
                    painter = painterResource(R.drawable.ms_arrow_back),
                    contentDescription = null
                )
            }
        },
        trailing = trailing
    )
}

@Composable
internal fun AddQuickSettingsTileButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    TextButton(
        onClick = onClick,
        modifier = modifier,
        contentPadding = PaddingValues(0.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = BiliScriptTheme.colors.tintedAccentText)
    ) {
        Icon(painterResource(R.drawable.ms_add), contentDescription = null, modifier = Modifier.size(20.dp))
        Spacer(Modifier.size(BiliScriptSpacing.related))
        Text("添加到系统快捷设置", style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
internal fun SettingsGroupCard(
    title: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(BiliScriptSpacing.group),
    subtle: Boolean = false,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        BiliSectionHeader(title = title, trailing = trailing)
        BiliSurfaceCard(
            modifier = Modifier.fillMaxWidth(),
            contentPadding = contentPadding,
            subtle = subtle,
            content = content
        )
    }
}

@Composable
internal fun SettingsDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(
        color = BiliScriptTheme.colors.divider,
        thickness = 0.5.dp,
        modifier = modifier.padding(vertical = BiliScriptSpacing.item)
    )
}

@Composable
internal fun SettingsRowDivider(
    modifier: Modifier = Modifier,
    startIndent: Dp = BiliMenuTextIndent,
    endIndent: Dp = BiliScriptSpacing.group
) {
    HorizontalDivider(
        color = BiliScriptTheme.colors.divider,
        thickness = 0.5.dp,
        modifier = modifier.padding(start = startIndent, end = endIndent)
    )
}

@Composable
internal fun SettingsEntryRow(
    @DrawableRes icon: Int,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    statusText: String = "",
    enabled: Boolean = true,
    testTag: String? = null,
    searchKey: String? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = if (enabled) colors.textSecondary else colors.textFaint,
            modifier = Modifier.size(BiliMenuIconSize)
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = title,
                style = BiliScriptTheme.typography.emphasizedBody,
                color = if (enabled) colors.textPrimary else colors.textFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (subtitle.isNotBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (enabled) colors.textSecondary else colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            if (statusText.isNotBlank()) {
                val showDot = statusText.startsWith("已") || statusText.startsWith("未")
                if (showDot) {
                    val tone = if (statusText.startsWith("已")) BiliStatusTone.SUCCESS else BiliStatusTone.NEUTRAL
                    BiliStatusDot(label = statusText, tone = tone)
                } else {
                    Text(
                        text = statusText,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = if (enabled) colors.textSecondary else colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.End
                    )
                }
            }
            Icon(
                painter = painterResource(R.drawable.ms_keyboard_arrow_right),
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
internal fun SettingsCollapsibleCard(
    title: String,
    modifier: Modifier = Modifier,
    statusText: String? = null,
    modified: Boolean = false,
    initialExpanded: Boolean = false,
    triggerTestTag: String? = null,
    searchKey: String? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    var expanded by rememberSaveable(initialExpanded) { mutableStateOf(initialExpanded) }
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = tween(durationMillis = 180),
        label = "settings_collapsible_chevron"
    )

    BiliSurfaceCard(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(0.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier)
                .then(if (triggerTestTag != null) Modifier.testTag(triggerTestTag) else Modifier)
                .semantics {
                    stateDescription = if (expanded) "已展开" else "已折叠"
                }
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail, Alignment.End)
            ) {
                if (!statusText.isNullOrBlank()) {
                    Text(
                        text = statusText,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (modified) colors.accent else colors.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.End,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                }
                Icon(
                    painter = painterResource(R.drawable.ms_keyboard_arrow_down),
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier
                        .size(18.dp)
                        .rotate(chevronRotation)
                )
            }
        }
        AnimatedVisibility(
            visible = expanded,
            enter = expandVertically(animationSpec = tween(200)) + fadeIn(animationSpec = tween(180)),
            exit = shrinkVertically(animationSpec = tween(180)) + fadeOut(animationSpec = tween(140))
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                HorizontalDivider(color = colors.divider, thickness = 0.5.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(BiliScriptSpacing.group),
                    content = content
                )
            }
        }
    }
}

@Composable
internal fun SettingsToggleRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    enabled: Boolean = true,
    testTag: String? = null,
    searchKey: String? = null
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .toggleable(value = checked, enabled = enabled, role = Role.Switch) { next ->
                haptic.performToggleFeedback(next)
                onCheckedChange(next)
            }
            .padding(vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = if (enabled) colors.textPrimary else colors.textFaint
            )
            if (!subtitle.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
            }
        }
        BiliSwitch(
            checked = checked,
            onCheckedChange = null,
            enabled = enabled
        )
    }
}

internal val SettingsPickerChevronSize = 18.dp

@Composable
internal fun <T> SettingsPickerRow(
    title: String,
    options: List<SettingsOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    valueBelowTitle: String? = null,
    subtitle: String? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
    enabled: Boolean = true,
    testTag: String? = null,
    searchKey: String? = null
) {
    val colors = BiliScriptTheme.colors
    var expanded by remember { mutableStateOf(false) }
    val valueColor = if (enabled) colors.tintedAccentText else colors.textFaint

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(enabled = enabled, role = Role.Button) { expanded = true }
            .padding(vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        leadingIcon?.invoke()
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = if (enabled) colors.textPrimary else colors.textFaint
            )
            if (valueBelowTitle != null) {
                Text(
                    text = valueBelowTitle,
                    style = MaterialTheme.typography.labelLarge,
                    color = valueColor
                )
            }
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            if (valueBelowTitle == null) {
                Text(
                    text = options.firstOrNull { it.value == selected }?.label ?: selected.toString(),
                    style = MaterialTheme.typography.bodyMedium,
                    color = valueColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Icon(
                painter = painterResource(R.drawable.ms_keyboard_arrow_right),
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(SettingsPickerChevronSize)
            )
        }
    }

    if (expanded) {
        SettingsOptionPickerDialog(
            title = title,
            options = options,
            selected = selected,
            onSelect = { value ->
                expanded = false
                onSelect(value)
            },
            onDismiss = { expanded = false }
        )
    }
}

@Composable
internal fun <T> SettingsOptionPickerDialog(
    title: String,
    options: List<SettingsOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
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
                modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp),
                compact = true,
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                items(options) { option ->
                    val isSelected = option.value == selected
                    val twoLine = !option.description.isNullOrBlank()
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .background(if (isSelected) colors.accentSoft else Color.Transparent)
                            .selectable(
                                selected = isSelected,
                                role = Role.RadioButton,
                                onClick = { onSelect(option.value) }
                            )
                            .heightIn(min = if (twoLine) 72.dp else BiliScriptTouchMin)
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                    ) {
                        option.leadingIcon?.invoke()
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = option.label,
                                style = BiliScriptTheme.typography.settingsOption(isSelected),
                                color = if (isSelected) colors.accent else colors.textPrimary
                            )
                            if (!option.description.isNullOrBlank()) {
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
                                Text(
                                    text = option.description,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary
                                )
                            }
                        }
                        if (isSelected) {
                            Icon(
                                painter = painterResource(R.drawable.ms_check),
                                contentDescription = null,
                                tint = colors.tintedAccentText,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            BiliSecondaryButton(text = "关闭", onClick = onDismiss)
        }
    )
}

@Composable
internal fun <T> SettingsSegmentedField(
    title: String,
    options: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    enabled: Boolean = true,
    testTag: String? = null,
    searchKey: String? = null
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = if (enabled) colors.textPrimary else colors.textFaint
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
            }
        }
        BiliSegmentedControl(
            options = options,
            selected = selected,
            onSelect = onSelect,
            enabled = enabled,
            modifier = if (testTag != null) Modifier.testTag(testTag) else Modifier
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun <T> SettingsChoiceChips(
    options: List<SettingsOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    tabular: Boolean = false,
    tagPrefix: String? = null
) {
    val colors = BiliScriptTheme.colors
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        options.forEach { option ->
            val isSelected = option.value == selected
            val shape = RoundedCornerShape(BiliScriptRadius.md)
            Surface(
                shape = shape,
                color = if (isSelected) colors.accentSoft else colors.surface2,
                border = if (isSelected) null else BorderStroke(1.dp, colors.border),
                tonalElevation = 0.dp,
                shadowElevation = 0.dp,
                modifier = Modifier
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(shape)
                    .then(
                        if (tagPrefix != null) Modifier.testTag("${tagPrefix}_${option.value}") else Modifier
                    )
                    .selectable(
                        selected = isSelected,
                        role = Role.Tab,
                        onClick = { if (!isSelected) onSelect(option.value) }
                    )
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                ) {
                    val baseStyle = BiliScriptTheme.typography.actionLabel(isSelected)
                    Text(
                        text = option.label,
                        style = if (tabular) tabularNumberStyle(baseStyle) else baseStyle,
                        color = if (isSelected) colors.accent else colors.textPrimary,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@Composable
internal fun SettingsTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    supportingText: String? = null,
    errorText: String? = null,
    enabled: Boolean = true,
    readOnly: Boolean = false,
    monospace: Boolean = false,
    isSecret: Boolean = false,
    secretVisible: Boolean = false,
    onToggleSecretVisible: (() -> Unit)? = null,
    fieldTestTag: String? = null,
    searchKey: String? = null
) {
    val colors = BiliScriptTheme.colors
    val textStyle: TextStyle = if (monospace) {
        codeTextStyle(MaterialTheme.typography.bodyMedium)
    } else {
        MaterialTheme.typography.bodyMedium
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .then(if (searchKey != null) Modifier.settingsSearchAnchor(searchKey) else Modifier)
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = colors.textPrimary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        val fieldModifier = Modifier.fillMaxWidth()
            .then(if (fieldTestTag != null) Modifier.testTag(fieldTestTag) else Modifier)
        val shape = RoundedCornerShape(colors.inputRadius)
        val hint: (@Composable () -> Unit)? = if (placeholder.isEmpty()) null else {
            {
                Text(
                    text = placeholder,
                    style = textStyle,
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (isSecret) {
            OutlinedSecureTextField(
                state = rememberBoundTextFieldState(value, onValueChange),
                modifier = fieldModifier,
                enabled = enabled && !readOnly,
                textStyle = textStyle,
                isError = !errorText.isNullOrBlank(),
                textObfuscationMode = if (secretVisible) TextObfuscationMode.Visible else TextObfuscationMode.Hidden,
                placeholder = hint,
                trailingIcon = if (onToggleSecretVisible == null) null else {
                    {
                        BiliTouchIconButton(
                            onClick = onToggleSecretVisible,
                            contentDescription = if (secretVisible) "隐藏密钥" else "显示密钥",
                            enabled = enabled
                        ) {
                            Icon(
                                painter = painterResource(if (secretVisible) R.drawable.ms_visibility_off else R.drawable.ms_visibility),
                                contentDescription = null,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    }
                },
                shape = shape,
                colors = biliFormFieldColors()
            )
        } else {
            OutlinedTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = fieldModifier,
                enabled = enabled,
                readOnly = readOnly,
                singleLine = true,
                textStyle = textStyle,
                isError = !errorText.isNullOrBlank(),
                placeholder = hint,
                shape = shape,
                colors = biliFormFieldColors()
            )
        }
        if (!errorText.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = errorText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        } else if (!supportingText.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = supportingText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
        }
    }
}
