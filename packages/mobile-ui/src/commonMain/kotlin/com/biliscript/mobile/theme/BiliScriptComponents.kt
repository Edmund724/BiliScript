package com.biliscript.mobile.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filterIsInstance

internal data class VisualPreferences(
    val reducedMotion: Boolean = false,
    val highContrast: Boolean = false,
    val reducedTransparency: Boolean = false
) {
    val opaque get() = reducedTransparency || highContrast
}

internal val LocalVisualPreferences = staticCompositionLocalOf { VisualPreferences() }

internal fun BiliScriptColors.surfaceShadows(elevated: Boolean, subtle: Boolean): List<Shadow> {
    fun layer(color: Color, radius: Dp, y: Dp) =
        Shadow(radius = radius, color = color, offset = DpOffset(0.dp, y))

    if (isDark && (isEditorial || !elevated)) return emptyList()
    if (isEditorial) {
        val color = Color(0xFF141413).copy(alpha = if (elevated) 0.05f else 0.03f)
        return listOf(layer(color, if (elevated) 3.dp else 2.dp, 1.dp))
    }
    val base = Color(0xFF0F172A)
    if (!elevated && subtle) return listOf(layer(base.copy(alpha = 0.02f), 1.dp, 1.dp))
    if (isDark) return listOf(layer(Color.Black.copy(alpha = 0.34f), 10.dp, 3.dp))
    val contact = layer(base.copy(alpha = 0.03f), 2.dp, 1.dp)
    if (!elevated) return listOf(contact)
    return listOf(layer(base.copy(alpha = 0.08f), 10.dp, 3.dp), contact)
}

internal val LocalSurfaceShadow = staticCompositionLocalOf<@Composable (Dp?, Boolean, Boolean) -> Modifier> {
    { radius, elevated, subtle ->
        val colors = BiliScriptTheme.colors
        remember(colors, radius, elevated, subtle) {
            val shape = if (radius == null) CircleShape else RoundedCornerShape(radius)
            colors.surfaceShadows(elevated, subtle).fold<Shadow, Modifier>(Modifier) { modifier, shadow ->
                modifier.dropShadow(shape, shadow)
            }
        }
    }
}

@Composable
internal fun Modifier.biliSurfaceShadow(
    cornerRadius: Dp,
    elevated: Boolean = false,
    subtle: Boolean = false
): Modifier = then(LocalSurfaceShadow.current(cornerRadius, elevated, subtle))

internal val LocalInputPauseEffect = staticCompositionLocalOf<@Composable (() -> Unit) -> Unit> { {} }

internal fun biliSurfaceBorder(
    colors: BiliScriptColors,
    focused: Boolean = false,
    isError: Boolean = false
): BorderStroke = when {
    isError -> BorderStroke(1.dp, colors.danger)
    colors.isEditorial -> BorderStroke(1.dp, if (focused) colors.accent else colors.border)
    colors.isDark -> BorderStroke(
        width = if (focused) 1.dp else 0.5.dp,
        color = if (focused) colors.accent.copy(alpha = 0.72f) else Color.White.copy(alpha = 0.09f)
    )
    focused -> BorderStroke(1.dp, colors.accent.copy(alpha = 0.45f))
    else -> BorderStroke(0.5.dp, Color(0xFF14171C).copy(alpha = 0.08f))
}

@Composable
internal fun Modifier.biliCanvasMist(background: Color = BiliScriptTheme.colors.canvas): Modifier {
    val colors = BiliScriptTheme.colors
    if (colors.isEditorial || background != colors.canvas ||
        LocalVisualPreferences.current.opaque
    ) return this
    return drawWithCache {
        val mist = Brush.verticalGradient(listOf(colors.mistTop, background), endY = 200.dp.toPx())
        onDrawBehind { drawRect(mist) }
    }
}

private class BoundTextField(initial: String) {
    val state = TextFieldState(initial)
    private var synced = initial

    fun replace(value: String) {
        // 模型回传上一次编辑时，不能打断输入法的新一轮组词。
        if (value == synced) return
        synced = value
        if (!state.text.contentEquals(value)) state.setTextAndPlaceCursorAtEnd(value)
    }

    fun publish(onChange: (String) -> Unit) {
        val text = state.text.toString()
        if (text == synced) return
        synced = text
        onChange(text)
    }
}

@Composable
internal fun rememberBoundTextFieldState(value: String, onValueChange: (String) -> Unit): TextFieldState {
    // 由调用方恢复草稿，避免将密钥交给系统保存。
    val field = remember { BoundTextField(value) }
    val onChange by rememberUpdatedState(onValueChange)
    LaunchedEffect(value) { field.replace(value) }
    LaunchedEffect(field) {
        snapshotFlow { field.state.text.toString() }.collect { field.publish(onChange) }
    }
    LocalInputPauseEffect.current { field.publish(onChange) }
    return field.state
}

@Composable
internal fun BiliInputField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    inputTestTag: String? = null,
    enabled: Boolean = true,
    isError: Boolean = false,
    minHeight: Dp = 46.dp,
    containerColor: Color = BiliScriptTheme.colors.card,
    textStyle: TextStyle = MaterialTheme.typography.bodyMedium,
    placeholderStyle: TextStyle = textStyle,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    onKeyboardAction: KeyboardActionHandler? = null,
    focusRequester: FocusRequester? = null,
    onFocusChanged: ((Boolean) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    var focused by remember { mutableStateOf(false) }
    val radius = colors.inputRadius
    val shape = RoundedCornerShape(radius)
    val resolvedBg = if (enabled) containerColor else colors.surface3
    val resolvedTextStyle = textStyle.copy(color = if (enabled) colors.textPrimary else colors.textFaint)

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .then(LocalSurfaceShadow.current(radius, false, true)),
        shape = shape,
        color = resolvedBg,
        border = biliSurfaceBorder(colors = colors, focused = focused, isError = isError),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = minHeight)
                .padding(
                    start = if (leading != null) BiliScriptSpacing.item else BiliScriptSpacing.group,
                    end = if (trailing != null) BiliScriptSpacing.detail else BiliScriptSpacing.group,
                    top = BiliScriptSpacing.detail,
                    bottom = BiliScriptSpacing.detail
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            if (leading != null) {
                leading()
            }
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart
            ) {
                if (value.isEmpty()) {
                    Text(
                        text = placeholder,
                        style = placeholderStyle,
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                BasicTextField(
                    state = rememberBoundTextFieldState(value, onValueChange),
                    enabled = enabled,
                    lineLimits = TextFieldLineLimits.SingleLine,
                    textStyle = resolvedTextStyle,
                    cursorBrush = SolidColor(colors.accent),
                    keyboardOptions = keyboardOptions,
                    onKeyboardAction = onKeyboardAction,
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
                        .onFocusChanged { state ->
                            focused = state.isFocused
                            onFocusChanged?.invoke(state.isFocused)
                        }
                        .then(if (inputTestTag != null) Modifier.testTag(inputTestTag) else Modifier)
                )
            }
            if (trailing != null) {
                trailing()
            }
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
internal fun BiliEmptyStateText(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        modifier = modifier.fillMaxWidth(),
        color = BiliScriptTheme.colors.textFaint,
        style = BiliScriptTheme.typography.supportingText,
        textAlign = TextAlign.Center
    )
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
        BiliStatusTone.ACCENT -> colors.tintedAccentText
        BiliStatusTone.SUCCESS -> colors.success
        BiliStatusTone.WARN -> colors.warn
        BiliStatusTone.DANGER -> colors.danger
    }
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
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
internal fun BiliSurfaceCard(
    modifier: Modifier = Modifier,
    cornerRadius: Dp = BiliScriptTheme.colors.cardRadius,
    contentPadding: PaddingValues = PaddingValues(BiliScriptSpacing.group),
    elevated: Boolean = false,
    onClick: (() -> Unit)? = null,
    subtle: Boolean = false,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    val containerColor = if (elevated) colors.elevated else colors.card
    val radius = if (subtle) cornerRadius.coerceAtMost(BiliScriptRadius.xl) else cornerRadius
    val shape = RoundedCornerShape(radius)
    val border = if (subtle && !LocalVisualPreferences.current.highContrast) null else biliSurfaceBorder(colors)
    val decoratedModifier = modifier.then(LocalSurfaceShadow.current(radius, elevated, subtle))
    if (onClick != null) {
        Surface(
            onClick = onClick,
            modifier = decoratedModifier,
            shape = shape,
            color = containerColor,
            contentColor = colors.textPrimary,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
            border = border
        ) {
            Column(modifier = Modifier.padding(contentPadding), content = content)
        }
    } else {
        Surface(
            modifier = decoratedModifier,
            shape = shape,
            color = containerColor,
            contentColor = colors.textPrimary,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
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
    minHeight: Dp = ControlTouchMin,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.accent,
        activeContent = colors.onAccent,
        activeBorder = null,
        minHeight = minHeight,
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
    minHeight: Dp = ControlTouchMin,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.surface2,
        activeContent = colors.textPrimary,
        activeBorder = biliSurfaceBorder(colors = colors),
        minHeight = minHeight,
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
    minHeight: Dp = ControlTouchMin,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val container = if (solid) colors.danger else colors.dangerSoft
    val content = if (solid) {
        if (colors.isDark) colors.onAccent else Color.White
    } else {
        colors.danger
    }
    val border = if (solid) null else if (colors.isEditorial) BorderStroke(1.dp, colors.danger.copy(alpha = 0.28f)) else null
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = container,
        activeContent = content,
        activeBorder = border,
        minHeight = minHeight,
        modifier = modifier,
        enabled = enabled,
        busy = busy,
        leadingIcon = leadingIcon
    )
}

@Composable
private fun InteractionSource.buttonContainerColor(base: Color, interactive: Boolean): Color {
    if (!interactive) return base

    val fill = BiliScriptTheme.colors.hoverFill
    val focused by collectIsFocusedAsState()
    val hovered by collectIsHoveredAsState()
    val background = if (focused || hovered) fill.compositeOver(base) else base
    val press = remember { Animatable(0f) }
    LaunchedEffect(this) {
        // 滚动容器中的轻点可能在同一帧按下并松开，直接监听事件才能保留反馈。
        interactions.filterIsInstance<PressInteraction>().collectLatest { interaction ->
            when (interaction) {
                is PressInteraction.Press -> press.snapTo(1f)
                is PressInteraction.Release -> press.animateTo(0f, tween(80))
                is PressInteraction.Cancel -> press.snapTo(0f)
            }
        }
    }
    return fill.copy(alpha = fill.alpha * press.value).compositeOver(background)
}

@Composable
private fun BiliActionButton(
    text: String,
    onClick: () -> Unit,
    activeContainer: Color,
    activeContent: Color,
    activeBorder: BorderStroke?,
    modifier: Modifier,
    enabled: Boolean,
    busy: Boolean,
    minHeight: Dp,
    leadingIcon: (@Composable () -> Unit)?
) = CompositionLocalProvider(LocalRippleConfiguration provides null) {
    val colors = BiliScriptTheme.colors
    val interactive = enabled && !busy
    val interactionSource = remember { MutableInteractionSource() }
    val trueDisabled = !enabled && !busy
    val resolvedContainer = if (trueDisabled) colors.surface3 else activeContainer
    val resolvedContent = if (trueDisabled) colors.textFaint else activeContent
    val resolvedBorder = if (trueDisabled) null else activeBorder

    Button(
        onClick = onClick,
        enabled = interactive,
        interactionSource = interactionSource,
        shape = CircleShape,
        border = resolvedBorder,
        contentPadding = PaddingValues(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.related),
        elevation = null,
        colors = ButtonDefaults.buttonColors(
            containerColor = interactionSource.buttonContainerColor(activeContainer, interactive),
            contentColor = activeContent,
            disabledContainerColor = resolvedContainer,
            disabledContentColor = resolvedContent
        ),
        modifier = modifier
            .heightIn(min = minHeight)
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
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
        } else if (leadingIcon != null) {
            CompositionLocalProvider(LocalContentColor provides resolvedContent) {
                leadingIcon()
            }
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
        }
        Text(
            text = text,
            style = if (minHeight >= MediumButtonHeight) {
                BiliScriptTheme.typography.emphasizedBody
            } else {
                BiliScriptTheme.typography.strongLabelLarge
            },
            textAlign = TextAlign.Center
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
    val interactionSource = remember { MutableInteractionSource() }
    IconControl(label = contentDescription, interactive = interactive, modifier = Modifier) {
        CompositionLocalProvider(LocalRippleConfiguration provides null) {
            IconButton(
                onClick = onClick,
                modifier = modifier.size(BiliScriptTouchMin).semantics {
                    this.contentDescription = contentDescription
                    if (busy) stateDescription = "处理中"
                },
                enabled = interactive,
                interactionSource = interactionSource,
                shape = if (active) MaterialTheme.shapes.medium else CircleShape,
                colors = IconButtonDefaults.iconButtonColors(
                    containerColor = interactionSource.buttonContainerColor(backgroundColor, interactive),
                    contentColor = resolvedTint,
                    disabledContainerColor = backgroundColor,
                    disabledContentColor = resolvedTint
                )
            ) {
                if (busy && showBusyIndicator) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = resolvedTint)
                } else {
                    icon()
                }
            }
        }
    }
}

@Immutable
internal data class BiliSegmentOption<T>(
    val value: T,
    val label: String,
    val testTag: String? = null
)

internal val readerPaletteOptions = listOf(
    BiliSegmentOption(ReaderPalette.FLYME, "蓝雾玻璃"),
    BiliSegmentOption(ReaderPalette.EDITORIAL, "数字刊物")
)

@Composable
internal fun Modifier.pillOption(
    selected: Boolean,
    enabled: Boolean,
    role: Role,
    onClick: () -> Unit
): Modifier {
    val interaction = remember { MutableInteractionSource() }
    val tint = interaction.buttonContainerColor(Color.Transparent, enabled && !selected)
    return clip(CircleShape)
        .background(tint)
        .selectable(
            selected = selected,
            enabled = enabled,
            interactionSource = interaction,
            indication = null,
            role = role,
            onClick = onClick
        )
}

@Composable
internal fun <T> BiliSegmentedControl(
    options: List<BiliSegmentOption<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    fillWidth: Boolean = true,
    compact: Boolean = false,
    role: Role = Role.RadioButton,
    backdropColor: Color = BiliScriptTheme.colors.card,
    indicatorColor: Color = BiliScriptTheme.colors.accentSoft
) {
    val colors = BiliScriptTheme.colors
    if (options.isEmpty()) return
    val selectedIndex = options.indexOfFirst { it.value == selected }.coerceAtLeast(0)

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
        elevatedFloatingBar = false,
        variant = LiquidGlassTrackVariant.INLINE_PILL,
        contentHalfHeight = if (compact) 7.5.dp else 9.dp,
        backdropColor = backdropColor,
        indicatorColor = indicatorColor
    ) { index, visuallyActive, onTap ->
        val option = options[index]
        val isSelected = option.value == selected
        val textColor = when {
            !enabled -> colors.textFaint
            visuallyActive -> colors.tintedAccentText
            else -> colors.textSecondary
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .then(if (fillWidth) Modifier.fillMaxWidth() else Modifier)
                .heightIn(min = if (compact) 38.dp else 36.dp)
                .then(if (option.testTag != null) Modifier.testTag(option.testTag) else Modifier)
                .pillOption(isSelected, enabled, role, onTap)
                .padding(horizontal = if (compact) BiliScriptSpacing.item else BiliScriptSpacing.related)
        ) {
            Text(
                text = option.label,
                style = BiliScriptTheme.typography.segment(visuallyActive, compact),
                color = textColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
