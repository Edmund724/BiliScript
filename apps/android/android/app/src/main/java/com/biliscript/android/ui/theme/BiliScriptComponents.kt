package com.biliscript.android.ui.theme

import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.provider.Settings
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.roundToInt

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

internal fun Modifier.biliSurfaceShadow(
    cornerRadius: Dp,
    elevated: Boolean = false,
    focused: Boolean = false,
    subtle: Boolean = false,
    isError: Boolean = false
): Modifier = composed {
    val colors = BiliScriptTheme.colors
    if (colors.isEditorial && colors.isDark) {
        return@composed this
    }
    if (colors.isDark && !elevated) {
        return@composed this
    }
    val density = LocalDensity.current
    val cornerPx = with(density) { cornerRadius.toPx() }

    if (colors.isEditorial) {
        val shadowColorArgb = Color(0xFF141413).copy(alpha = if (elevated) 0.05f else 0.03f).toArgb()
        val blurPx = with(density) { (if (elevated) 3.dp else 2.dp).toPx() }
        val offsetYPx = with(density) { 1.dp.toPx() }
        val shadowPaint = remember(shadowColorArgb, blurPx) {
            AndroidPaint().apply {
                isAntiAlias = true
                color = shadowColorArgb
                maskFilter = BlurMaskFilter(blurPx, BlurMaskFilter.Blur.NORMAL)
            }
        }
        return@composed drawBehind {
            drawIntoCanvas { canvas ->
                canvas.nativeCanvas.drawRoundRect(
                    0f,
                    offsetYPx,
                    size.width,
                    size.height + offsetYPx,
                    cornerPx,
                    cornerPx,
                    shadowPaint
                )
            }
        }
    }

    if (!elevated) {
        val contactAlpha = if (subtle) 0.03f else 0.04f
        val contactColorArgb = Color(0xFF0F172A).copy(alpha = contactAlpha).toArgb()
        val contactBlurPx = with(density) { (if (subtle) 2.dp else 2.5.dp).toPx() }
        val contactOffsetYPx = with(density) { 1.dp.toPx() }
        val contactPaint = remember(contactColorArgb, contactBlurPx) {
            AndroidPaint().apply {
                isAntiAlias = true
                color = contactColorArgb
                maskFilter = BlurMaskFilter(contactBlurPx, BlurMaskFilter.Blur.NORMAL)
            }
        }
        return@composed drawBehind {
            drawIntoCanvas { canvas ->
                canvas.nativeCanvas.drawRoundRect(
                    0f,
                    contactOffsetYPx,
                    size.width,
                    size.height + contactOffsetYPx,
                    cornerPx,
                    cornerPx,
                    contactPaint
                )
            }
        }
    }

    val ambientAlpha = if (colors.isDark) 0.34f else 0.08f
    val ambientColorArgb = (if (colors.isDark) Color.Black else Color(0xFF0F172A))
        .copy(alpha = ambientAlpha)
        .toArgb()
    val ambientBlurPx = with(density) { 10.dp.toPx() }
    val ambientOffsetYPx = with(density) { 3.dp.toPx() }
    val ambientPaint = remember(ambientColorArgb, ambientBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = ambientColorArgb
            maskFilter = BlurMaskFilter(ambientBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }

    val contactColorArgb = if (!colors.isDark) {
        Color(0xFF0F172A).copy(alpha = 0.04f).toArgb()
    } else {
        0
    }
    val contactBlurPx = with(density) { 2.5.dp.toPx() }
    val contactOffsetYPx = with(density) { 1.dp.toPx() }
    val contactPaint = remember(contactColorArgb, contactBlurPx) {
        if (contactColorArgb == 0) {
            null
        } else {
            AndroidPaint().apply {
                isAntiAlias = true
                color = contactColorArgb
                maskFilter = BlurMaskFilter(contactBlurPx, BlurMaskFilter.Blur.NORMAL)
            }
        }
    }

    drawBehind {
        drawIntoCanvas { canvas ->
            canvas.nativeCanvas.drawRoundRect(
                0f,
                ambientOffsetYPx,
                size.width,
                size.height + ambientOffsetYPx,
                cornerPx,
                cornerPx,
                ambientPaint
            )
            if (contactPaint != null) {
                canvas.nativeCanvas.drawRoundRect(
                    0f,
                    contactOffsetYPx,
                    size.width,
                    size.height + contactOffsetYPx,
                    cornerPx,
                    cornerPx,
                    contactPaint
                )
            }
        }
    }
}

@Composable
internal fun BiliSeamlessTopBar(
    title: String,
    modifier: Modifier = Modifier,
    titleStyle: TextStyle = MaterialTheme.typography.titleLarge,
    titleTestTag: String? = null,
    applyStatusBarPadding: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val hasActions = leading != null || trailing != null
    Box(
        modifier = modifier
            .fillMaxWidth()
            .then(if (applyStatusBarPadding) Modifier.statusBarsPadding() else Modifier)
            .heightIn(min = BiliScriptTouchMin + BiliScriptSpacing.sm)
            .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs)
    ) {
        if (leading != null) {
            Box(
                modifier = Modifier.align(Alignment.CenterStart),
                contentAlignment = Alignment.CenterStart
            ) {
                leading()
            }
        }
        Text(
            text = title,
            style = titleStyle,
            color = colors.textPrimary,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .align(Alignment.Center)
                .fillMaxWidth()
                .padding(horizontal = if (hasActions) 52.dp else BiliScriptSpacing.md)
                .then(if (titleTestTag != null) Modifier.testTag(titleTestTag) else Modifier)
        )
        if (trailing != null) {
            Box(
                modifier = Modifier.align(Alignment.CenterEnd),
                contentAlignment = Alignment.CenterEnd
            ) {
                trailing()
            }
        }
    }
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
    keyboardActions: KeyboardActions = KeyboardActions.Default,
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
            .biliSurfaceShadow(
                cornerRadius = radius,
                focused = focused,
                subtle = true,
                isError = isError
            ),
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
                    start = if (leading != null) BiliScriptSpacing.md else BiliScriptSpacing.lg,
                    end = if (trailing != null) BiliScriptSpacing.xs else BiliScriptSpacing.lg,
                    top = BiliScriptSpacing.xs,
                    bottom = BiliScriptSpacing.xs
                ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.xs)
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
                    value = value,
                    onValueChange = onValueChange,
                    enabled = enabled,
                    singleLine = true,
                    textStyle = resolvedTextStyle,
                    cursorBrush = SolidColor(colors.accent),
                    keyboardOptions = keyboardOptions,
                    keyboardActions = keyboardActions,
                    modifier = Modifier
                        .fillMaxWidth()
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

@Composable
internal fun biliFormFieldColors(
    containerColor: Color = BiliScriptTheme.colors.surface2
): TextFieldColors {
    val colors = BiliScriptTheme.colors
    val unfocusedBorder = when {
        colors.isEditorial -> colors.border
        colors.isDark -> Color.White.copy(alpha = 0.09f)
        else -> Color.Transparent
    }
    return OutlinedTextFieldDefaults.colors(
        focusedTextColor = colors.textPrimary,
        unfocusedTextColor = colors.textPrimary,
        disabledTextColor = colors.textFaint,
        focusedContainerColor = containerColor,
        unfocusedContainerColor = containerColor,
        disabledContainerColor = colors.surface3,
        focusedBorderColor = colors.accent,
        unfocusedBorderColor = unfocusedBorder,
        disabledBorderColor = unfocusedBorder,
        errorBorderColor = colors.danger,
        cursorColor = colors.accent
    )
}

@Composable
internal fun BiliSurfaceCard(
    modifier: Modifier = Modifier,
    cornerRadius: Dp = BiliScriptTheme.colors.cardRadius,
    contentPadding: PaddingValues = PaddingValues(BiliScriptSpacing.lg),
    elevated: Boolean = false,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = BiliScriptTheme.colors
    val containerColor = if (elevated) colors.elevated else colors.card
    val shape = RoundedCornerShape(cornerRadius)
    val border = biliSurfaceBorder(colors = colors)
    val decoratedModifier = modifier.biliSurfaceShadow(
        cornerRadius = cornerRadius,
        elevated = elevated
    )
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
    minHeight: Dp = BiliScriptTouchMin,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.accent,
        activeContent = colors.onAccent,
        activeBorder = null,
        elevateAccent = true,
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
    minHeight: Dp = BiliScriptTouchMin,
    leadingIcon: (@Composable () -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    BiliActionButton(
        text = text,
        onClick = onClick,
        activeContainer = colors.surface2,
        activeContent = colors.textPrimary,
        activeBorder = biliSurfaceBorder(colors = colors),
        elevateAccent = false,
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
    minHeight: Dp = BiliScriptTouchMin,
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
        elevateAccent = solid,
        minHeight = minHeight,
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
    elevateAccent: Boolean = false,
    minHeight: Dp = BiliScriptTouchMin,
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
        shape = RoundedCornerShape(BiliScriptRadius.pill),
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
    compact: Boolean = false,
    backdropColor: Color = BiliScriptTheme.colors.card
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
        variant = LiquidGlassTrackVariant.INLINE_PILL,
        contentHalfHeight = if (compact) 7.5.dp else 9.dp,
        backdropColor = backdropColor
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
internal fun BiliSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    valueRange: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    steps: Int = 0,
    onValueChangeFinished: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val reducedMotion = remember(context) {
        runCatching {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f
            ) <= 0.01f
        }.getOrDefault(false)
    }

    val start = valueRange.start
    val end = valueRange.endInclusive
    val span = (end - start).coerceAtLeast(0.0001f)
    val clamped = value.coerceIn(start, end)
    val targetFraction = ((clamped - start) / span).coerceIn(0f, 1f)

    var isDragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(targetFraction) }
    var lastSnappedValue by remember { mutableFloatStateOf(clamped) }

    val currentOnValueChange by rememberUpdatedState(onValueChange)
    val currentOnFinished by rememberUpdatedState(onValueChangeFinished)
    val currentEnabled by rememberUpdatedState(enabled)

    fun snapValue(rawFraction: Float): Float {
        val f = rawFraction.coerceIn(0f, 1f)
        val snappedFraction = if (steps > 0) {
            val intervals = steps + 1
            (f * intervals).roundToInt().toFloat() / intervals.toFloat()
        } else {
            f
        }
        return (start + snappedFraction * span).coerceIn(start, end)
    }

    val animatedFraction by animateFloatAsState(
        targetValue = if (isDragging) dragFraction else targetFraction,
        animationSpec = if (isDragging || reducedMotion) {
            snap()
        } else {
            spring(dampingRatio = 0.88f, stiffness = 520f)
        },
        label = "bili_slider_fraction"
    )

    val trackBg = if (colors.isDark) colors.surface3 else colors.surface2
    val fillBg = if (enabled) colors.accent else colors.textFaint.copy(alpha = 0.35f)
    val dotColor = if (enabled) Color.White else colors.card.copy(alpha = 0.72f)
    val trackHeightDp = 30.dp
    val dotInsetDp = 4.dp

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .semantics(mergeDescendants = true) {
                if (!enabled) disabled()
                progressBarRangeInfo = ProgressBarRangeInfo(
                    current = clamped,
                    range = valueRange,
                    steps = steps
                )
                setProgress { target ->
                    if (!currentEnabled) return@setProgress false
                    val targetFrac = ((target - start) / span).coerceIn(0f, 1f)
                    val next = snapValue(targetFrac)
                    if (abs(next - clamped) > 0.0001f) {
                        currentOnValueChange(next)
                        currentOnFinished?.invoke()
                    }
                    true
                }
            }
            .pointerInput(start, end, steps, enabled) {
                if (!enabled) return@pointerInput
                detectTapGestures { offset ->
                    val trackH = trackHeightDp.toPx()
                    val usable = (size.width - trackH).coerceAtLeast(1f)
                    val rawFrac = ((offset.x - trackH * 0.5f) / usable).coerceIn(0f, 1f)
                    val next = snapValue(rawFrac)
                    if (abs(next - lastSnappedValue) > 0.0001f) {
                        lastSnappedValue = next
                        haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    }
                    currentOnValueChange(next)
                    currentOnFinished?.invoke()
                }
            }
            .pointerInput(start, end, steps, enabled) {
                if (!enabled) return@pointerInput
                detectHorizontalDragGestures(
                    onDragStart = { offset ->
                        isDragging = true
                        val trackH = trackHeightDp.toPx()
                        val usable = (size.width - trackH).coerceAtLeast(1f)
                        val rawFrac = ((offset.x - trackH * 0.5f) / usable).coerceIn(0f, 1f)
                        val next = snapValue(rawFrac)
                        dragFraction = ((next - start) / span).coerceIn(0f, 1f)
                        if (abs(next - lastSnappedValue) > 0.0001f) {
                            lastSnappedValue = next
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }
                        currentOnValueChange(next)
                    },
                    onHorizontalDrag = { change, _ ->
                        change.consume()
                        val trackH = trackHeightDp.toPx()
                        val usable = (size.width - trackH).coerceAtLeast(1f)
                        val rawFrac = ((change.position.x - trackH * 0.5f) / usable).coerceIn(0f, 1f)
                        val next = snapValue(rawFrac)
                        dragFraction = ((next - start) / span).coerceIn(0f, 1f)
                        if (abs(next - lastSnappedValue) > 0.0001f) {
                            lastSnappedValue = next
                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }
                        currentOnValueChange(next)
                    },
                    onDragEnd = {
                        isDragging = false
                        currentOnFinished?.invoke()
                    },
                    onDragCancel = {
                        isDragging = false
                        currentOnFinished?.invoke()
                    }
                )
            }
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(trackHeightDp)
        ) {
            val h = size.height
            val w = size.width
            if (w <= h || h <= 0f) return@Canvas
            val radius = h * 0.5f
            val frac = animatedFraction.coerceIn(0f, 1f)

            drawRoundRect(
                color = trackBg,
                topLeft = Offset.Zero,
                size = Size(w, h),
                cornerRadius = CornerRadius(radius, radius)
            )

            val filledWidth = h + frac * (w - h)
            drawRoundRect(
                color = fillBg,
                topLeft = Offset.Zero,
                size = Size(filledWidth, h),
                cornerRadius = CornerRadius(radius, radius)
            )

            val dotInsetPx = dotInsetDp.toPx()
            val dotRadius = (radius - dotInsetPx).coerceAtLeast(2f)
            val dotCenterX = filledWidth - radius
            drawCircle(
                color = dotColor,
                radius = dotRadius,
                center = Offset(dotCenterX, radius)
            )
        }
    }
}

@Composable
internal fun BiliSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    val context = LocalContext.current
    val density = LocalDensity.current
    val reducedMotion = remember(context) {
        runCatching {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f
            ) <= 0.01f
        }.getOrDefault(false)
    }

    val progress by animateFloatAsState(
        targetValue = if (checked) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else spring(dampingRatio = 0.85f, stiffness = 520f),
        label = "bili_switch_progress"
    )

    val trackBg = when {
        !enabled && checked -> colors.surface3
        !enabled -> colors.surface2
        checked -> colors.accent
        colors.isDark -> colors.surface2
        else -> colors.card
    }
    val offBorderColor = when {
        !enabled -> colors.border
        colors.isDark -> Color.White.copy(alpha = 0.18f)
        colors.isEditorial -> Color(0xFF141413).copy(alpha = 0.16f)
        else -> Color(0xFF14171C).copy(alpha = 0.16f)
    }
    val thumbColor = when {
        !enabled -> colors.textFaint
        checked -> Color.White
        colors.isDark -> Color(0xFFE2E6EC)
        else -> Color.White
    }
    val thumbBorderColor = if (!colors.isDark) Color(0xFF0F172A).copy(alpha = 0.10f) else Color.Transparent
    val drawThumbShadow = !colors.isEditorial && !colors.isDark && enabled
    val shadowBlurPx = with(density) { 2.5.dp.toPx() }
    val shadowOffsetYPx = with(density) { 1.dp.toPx() }
    val shadowColorArgb = Color(0xFF0F172A).copy(alpha = 0.18f).toArgb()
    val thumbShadowPaint = remember(shadowColorArgb, shadowBlurPx) {
        AndroidPaint().apply {
            isAntiAlias = true
            color = shadowColorArgb
            maskFilter = BlurMaskFilter(shadowBlurPx, BlurMaskFilter.Blur.NORMAL)
        }
    }

    val interactiveModifier = if (onCheckedChange != null) {
        Modifier.toggleable(
            value = checked,
            enabled = enabled,
            role = Role.Switch,
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onValueChange = onCheckedChange
        )
    } else {
        Modifier
    }

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .sizeIn(minWidth = 52.dp, minHeight = BiliScriptTouchMin)
            .then(interactiveModifier)
    ) {
        Canvas(modifier = Modifier.size(width = 52.dp, height = 32.dp)) {
            val h = size.height
            val w = size.width
            val radius = h * 0.5f
            val strokePx = 1.dp.toPx()

            drawRoundRect(
                color = trackBg,
                topLeft = Offset.Zero,
                size = Size(w, h),
                cornerRadius = CornerRadius(radius, radius)
            )
            if (!checked || !enabled) {
                drawRoundRect(
                    color = offBorderColor,
                    topLeft = Offset(strokePx * 0.5f, strokePx * 0.5f),
                    size = Size(w - strokePx, h - strokePx),
                    cornerRadius = CornerRadius(radius - strokePx * 0.5f, radius - strokePx * 0.5f),
                    style = Stroke(width = strokePx)
                )
            }

            val thumbRadius = 13.dp.toPx()
            val inset = 3.dp.toPx()
            val minCx = inset + thumbRadius
            val maxCx = w - inset - thumbRadius
            val cx = minCx + (maxCx - minCx) * progress.coerceIn(0f, 1f)
            val cy = radius

            if (drawThumbShadow) {
                drawIntoCanvas { canvas ->
                    canvas.nativeCanvas.drawCircle(
                        cx,
                        cy + shadowOffsetYPx,
                        thumbRadius,
                        thumbShadowPaint
                    )
                }
            }
            drawCircle(
                color = thumbColor,
                radius = thumbRadius,
                center = Offset(cx, cy)
            )
            if (thumbBorderColor.alpha > 0f && !checked) {
                val hairlinePx = 0.5.dp.toPx()
                drawCircle(
                    color = thumbBorderColor,
                    radius = thumbRadius - hairlinePx * 0.5f,
                    center = Offset(cx, cy),
                    style = Stroke(width = hairlinePx)
                )
            }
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
        shape = RoundedCornerShape(colors.cardRadius),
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
