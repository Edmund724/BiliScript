package com.biliscript.android.ui.theme

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Composable
internal fun BiliSurfaceCard(
    modifier: Modifier = Modifier,
    cornerRadius: Dp = BiliScriptRadius.lg,
    contentPadding: PaddingValues = PaddingValues(BiliScriptSpacing.lg),
    elevated: Boolean = false,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    val containerColor = if (elevated) colors.elevated else colors.card
    val shape = RoundedCornerShape(cornerRadius)
    val border = BorderStroke(1.dp, colors.border)
    val shadow = if (colors.isEditorial) {
        0.dp
    } else if (elevated && !colors.isDark) {
        2.dp
    } else {
        0.dp
    }
    if (onClick != null) {
        Surface(
            onClick = onClick,
            modifier = modifier,
            shape = shape,
            color = containerColor,
            contentColor = colors.textPrimary,
            tonalElevation = 0.dp,
            shadowElevation = shadow,
            border = border
        ) {
            Column(modifier = Modifier.padding(contentPadding), content = content)
        }
    } else {
        Surface(
            modifier = modifier,
            shape = shape,
            color = containerColor,
            contentColor = colors.textPrimary,
            tonalElevation = 0.dp,
            shadowElevation = shadow,
            border = border
        ) {
            Column(modifier = Modifier.padding(contentPadding), content = content)
        }
    }
}

@Composable
internal fun BiliPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.accent,
        activeContent = colors.onAccent,
        activeBorder = null,
        modifier = modifier,
        enabled = enabled,
        busy = busy,
        leadingIcon = leadingIcon
    )
}

@Composable
internal fun BiliSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.surface2,
        activeContent = colors.textPrimary,
        activeBorder = BorderStroke(1.dp, colors.border),
        modifier = modifier,
        enabled = enabled,
        busy = busy,
        leadingIcon = leadingIcon
    )
}

@Composable
internal fun BiliDangerButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    solid: Boolean = false,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val container = if (solid) colors.danger else colors.dangerSoft
    val content = if (solid) {
        if (colors.isDark) colors.onAccent else Color.White
    } else {
        colors.danger
    }
    val border = if (solid) null else BorderStroke(1.dp, colors.danger.copy(alpha = 0.28f))
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = container,
        activeContent = content,
        activeBorder = border,
        modifier = modifier,
        enabled = enabled,
        busy = busy,
        leadingIcon = leadingIcon
    )
}

@Composable
private fun BiliActionButton(
    text: String,
    onClick: () -> Unit,
    activeContainer: Color,
    activeContent: Color,
    activeBorder: BorderStroke?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && !busy
    val trueDisabled = !enabled && !busy
    val resolvedContainer = if (trueDisabled) colors.surface3 else activeContainer
    val resolvedContent = if (trueDisabled) colors.textFaint else activeContent
    val resolvedBorder = if (trueDisabled) null else activeBorder

    Button(
        onClick = onClick,
        enabled = interactive,
        shape = RoundedCornerShape(BiliScriptRadius.md),
        border = resolvedBorder,
        contentPadding = PaddingValues(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.sm),
        elevation = ButtonDefaults.buttonElevation(
            defaultElevation = 0.dp,
            pressedElevation = 0.dp,
            focusedElevation = 0.dp,
            hoveredElevation = 0.dp,
            disabledElevation = 0.dp
        ),
        colors = ButtonDefaults.buttonColors(
            containerColor = activeContainer,
            contentColor = activeContent,
            disabledContainerColor = resolvedContainer,
            disabledContentColor = resolvedContent
        ),
        modifier = modifier
            .heightIn(min = BiliScriptTouchMin)
            .semantics {
                if (busy) stateDescription = "处理中"
            }
    ) {
        if (busy) {
            CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
                color = resolvedContent
            )
            Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
        } else if (leadingIcon != null) {
            CompositionLocalProvider(LocalContentColor provides resolvedContent) {
                leadingIcon()
            }
            Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
        }
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
internal fun BiliTouchIconButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    showBusyIndicator: Boolean = true,
    active: Boolean = false,
    tint: Color = BiliScriptTheme.colors.textPrimary,
    icon: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && !busy
    val resolvedTint = when {
        busy -> if (active) colors.accent else tint
        !enabled -> colors.textFaint
        active -> colors.accent
        else -> tint
    }
    val backgroundColor = when {
        active && (enabled || busy) -> colors.accentSoft
        else -> Color.Transparent
    }
    val shape = RoundedCornerShape(BiliScriptRadius.sm)

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
            .clip(shape)
            .background(backgroundColor, shape)
            .semantics {
                this.contentDescription = contentDescription
                this.role = Role.Button
                if (busy) this.stateDescription = "处理中"
            }
            .clickable(enabled = interactive, role = Role.Button, onClick = onClick)
    ) {
        if (busy && showBusyIndicator) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = resolvedTint
            )
        } else {
            CompositionLocalProvider(LocalContentColor provides resolvedTint) {
                icon()
            }
        }
    }
}

@Immutable
internal data class BiliSegmentOption<T>(
    val value: T,
    val label: String
)

@Composable
internal fun <T> BiliSegmentedControl(
    options: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    compact: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    if (options.isEmpty()) return
    val selectedIndex = options.indexOfFirst { it.value == selected }.coerceAtLeast(0)
    val itemShape = CircleShape

    BiliLiquidGlassPillTrack(
        count = options.size,
        selectedIndex = selectedIndex,
        onSelectIndex = { idx ->
            val target = options.getOrNull(idx)
            if (target != null && target.value != selected) {
                onSelect(target.value)
            }
        },
        modifier = modifier,
        enabled = enabled,
        fillWidth = fillWidth,
        outerPadding = if (compact) 3.dp else 4.dp,
        slotGap = if (compact) 2.dp else 4.dp,
        elevatedFloatingBar = false,
        contentHalfHeight = if (compact) 7.5.dp else 9.dp,
        backdropColor = if (colors.isDark) colors.surface2 else colors.canvas
    ) { index, visuallyActive, onTap ->
        val option = options[index]
        val isSelected = option.value == selected
        val textColor = when {
            !enabled -> colors.textFaint
            visuallyActive -> colors.pillActiveText
            else -> colors.pillInactiveText
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                .heightIn(min = BiliScriptTouchMin)
                .clip(itemShape)
                .selectable(
                    selected = isSelected,
                    enabled = enabled,
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    role = Role.Tab,
                    onClick = onTap
                )
                .padding(horizontal = if (compact) BiliScriptSpacing.md else BiliScriptSpacing.sm)
        ) {
            Text(
                text = option.label,
                style = (if (compact) MaterialTheme.typography.labelMedium else MaterialTheme.typography.labelLarge).copy(
                    fontWeight = if (visuallyActive) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = textColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
internal fun BiliSectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            color = colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (trailing != null) {
            Spacer(modifier = Modifier.width(BiliScriptSpacing.sm))
            trailing()
        }
    }
}

internal enum class BiliStatusTone {
    NEUTRAL,
    ACCENT,
    SUCCESS,
    WARN,
    DANGER
}

@Composable
internal fun BiliStatusDot(
    label: String,
    tone: BiliStatusTone = BiliStatusTone.NEUTRAL,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val dotColor = when (tone) {
        BiliStatusTone.NEUTRAL -> colors.textFaint
        BiliStatusTone.ACCENT -> colors.accent
        BiliStatusTone.SUCCESS -> colors.success
        BiliStatusTone.WARN -> colors.warn
        BiliStatusTone.DANGER -> colors.danger
    }
    val textColor = when (tone) {
        BiliStatusTone.NEUTRAL -> colors.textSecondary
        BiliStatusTone.ACCENT -> colors.accent
        BiliStatusTone.SUCCESS -> colors.success
        BiliStatusTone.WARN -> colors.warn
        BiliStatusTone.DANGER -> colors.danger
    }
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = textColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
internal fun BiliConfirmDialog(
    title: String,
    message: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    dismissLabel: String = "取消",
    destructive: Boolean = false,
    busy: Boolean = false
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        modifier = modifier,
        onDismissRequest = { if (!busy) onDismiss() },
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
            Text(
                text = message,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        },
        confirmButton = {
            if (destructive) {
                BiliDangerButton(
                    text = confirmLabel,
                    onClick = onConfirm,
                    busy = busy,
                    solid = true
                )
            } else {
                BiliPrimaryButton(
                    text = confirmLabel,
                    onClick = onConfirm,
                    busy = busy
                )
            }
        },
        dismissButton = {
            BiliSecondaryButton(
                text = dismissLabel,
                onClick = onDismiss,
                enabled = !busy
            )
        }
    )
}
