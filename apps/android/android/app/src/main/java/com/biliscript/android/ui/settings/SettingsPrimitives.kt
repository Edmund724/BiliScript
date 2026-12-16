package com.biliscript.android.ui.settings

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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliMenuIconSize
import com.biliscript.android.ui.theme.BiliMenuTextIndent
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
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliFormFieldColors
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.inputRadius
import com.biliscript.android.ui.theme.multilineInputRadius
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
                    imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                    contentDescription = null
                )
            }
        },
        trailing = trailing
    )
}

@Composable
internal fun SettingsGroupCard(
    title: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(BiliScriptSpacing.group),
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
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    statusText: String = "",
    enabled: Boolean = true,
    testTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Icon(
            imageVector = icon,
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
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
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
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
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
                    imageVector = Icons.Outlined.KeyboardArrowDown,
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
    testTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(enabled = enabled, role = Role.Switch) {
                onCheckedChange(!checked)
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
    enabled: Boolean = true,
    testTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    var expanded by remember { mutableStateOf(false) }
    val valueColor = if (enabled) colors.tintedAccentText else colors.textFaint

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(RoundedCornerShape(BiliScriptRadius.sm))
            .then(if (testTag != null) Modifier.testTag(testTag) else Modifier)
            .clickable(enabled = enabled, role = Role.Button) { expanded = true }
            .padding(vertical = BiliScriptSpacing.detail),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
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
                    color = valueColor,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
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
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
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
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 360.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                options.forEach { option ->
                    val isSelected = option.value == selected
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .background(if (isSelected) colors.accentSoft else Color.Transparent)
                            .selectable(
                                selected = isSelected,
                                role = Role.RadioButton,
                                onClick = { onSelect(option.value) }
                            )
                            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = option.label,
                                style = MaterialTheme.typography.bodyMedium.copy(
                                    fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal
                                ),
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
                                imageVector = Icons.Outlined.Check,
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
                    val baseStyle = MaterialTheme.typography.labelLarge.copy(
                        fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal
                    )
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
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else 6,
    monospace: Boolean = false,
    isSecret: Boolean = false,
    secretVisible: Boolean = false,
    onToggleSecretVisible: (() -> Unit)? = null,
    fieldTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    val textStyle: TextStyle = if (monospace) {
        codeTextStyle(MaterialTheme.typography.bodyMedium)
    } else {
        MaterialTheme.typography.bodyMedium
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = colors.textPrimary
        )
        Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            readOnly = readOnly,
            singleLine = singleLine,
            minLines = minLines,
            maxLines = maxLines,
            textStyle = textStyle,
            isError = !errorText.isNullOrBlank(),
            visualTransformation = if (isSecret && !secretVisible) {
                PasswordVisualTransformation()
            } else {
                VisualTransformation.None
            },
            placeholder = if (placeholder.isNotEmpty()) {
                {
                    Text(
                        text = placeholder,
                        style = textStyle,
                        color = colors.textFaint,
                        maxLines = if (singleLine) 1 else 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            } else {
                null
            },
            trailingIcon = if (isSecret && onToggleSecretVisible != null) {
                {
                    BiliTouchIconButton(
                        onClick = onToggleSecretVisible,
                        contentDescription = if (secretVisible) "隐藏密钥" else "显示密钥",
                        enabled = enabled
                    ) {
                        Icon(
                            imageVector = if (secretVisible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                            contentDescription = null,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
            } else {
                null
            },
            shape = RoundedCornerShape(
                if (singleLine) colors.inputRadius else colors.multilineInputRadius
            ),
            colors = biliFormFieldColors(),
            modifier = Modifier
                .fillMaxWidth()
                .then(if (fieldTestTag != null) Modifier.testTag(fieldTestTag) else Modifier)
        )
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

@Composable
internal fun SettingsMultilineEditor(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    onSave: () -> Unit,
    hasUnsavedChanges: Boolean,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    helperText: String? = null,
    maxBytes: Int = MAX_PROMPT_FIELD_BYTES,
    saving: Boolean = false,
    monospace: Boolean = false,
    secondaryActionLabel: String? = null,
    onSecondaryAction: (() -> Unit)? = null,
    fieldTestTag: String? = null,
    saveButtonTestTag: String? = null
) {
    val colors = BiliScriptTheme.colors
    val byteCount = remember(value) { utf8ByteLength(value) }
    val overLimit = byteCount > maxBytes

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                color = colors.textPrimary,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = "$byteCount / $maxBytes B",
                style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                color = if (overLimit) colors.danger else colors.textFaint
            )
        }

        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = false,
            minLines = 3,
            maxLines = 8,
            isError = overLimit,
            textStyle = if (monospace) {
                codeTextStyle(MaterialTheme.typography.bodySmall)
            } else {
                MaterialTheme.typography.bodyMedium
            },
            placeholder = if (placeholder.isNotEmpty()) {
                {
                    Text(
                        text = placeholder,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textFaint
                    )
                }
            } else {
                null
            },
            shape = RoundedCornerShape(colors.multilineInputRadius),
            colors = biliFormFieldColors(),
            modifier = Modifier
                .fillMaxWidth()
                .then(if (fieldTestTag != null) Modifier.testTag(fieldTestTag) else Modifier)
        )

        if (overLimit) {
            Text(
                text = "内容超出 $maxBytes 字节上限，请精简后再保存。",
                style = MaterialTheme.typography.bodySmall,
                color = colors.danger
            )
        } else if (!helperText.isNullOrBlank()) {
            Text(
                text = helperText,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BiliSecondaryButton(
                text = if (hasUnsavedChanges) "保存修改" else "已保存",
                onClick = onSave,
                enabled = hasUnsavedChanges && !overLimit,
                busy = saving,
                modifier = if (saveButtonTestTag != null) Modifier.testTag(saveButtonTestTag) else Modifier
            )
            if (secondaryActionLabel != null && onSecondaryAction != null) {
                BiliSecondaryButton(
                    text = secondaryActionLabel,
                    onClick = onSecondaryAction,
                    enabled = !saving
                )
            }
        }
    }
}
