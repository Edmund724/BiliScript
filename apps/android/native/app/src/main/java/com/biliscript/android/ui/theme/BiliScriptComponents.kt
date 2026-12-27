package com.biliscript.android.ui.theme

import android.app.UiModeManager
import android.content.Context
import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.os.Build
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SliderState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.biliscript.android.R
import com.biliscript.android.model.ReaderPalette
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filterIsInstance

internal fun isSystemReducedMotionEnabled(context: Context): Boolean = runCatching {
    Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f
    ) <= 0.01f
}.getOrDefault(false)

@Composable
internal fun rememberBiliReducedMotionEnabled(): Boolean {
    val context = LocalContext.current
    return remember(context) { isSystemReducedMotionEnabled(context) }
}

internal fun isSystemHighContrastEnabled(context: Context): Boolean = runCatching {
    val highContrastText = if (Build.VERSION.SDK_INT >= 36) {
        context.getSystemService(AccessibilityManager::class.java)?.isHighContrastTextEnabled == true
    } else {
        Settings.Secure.getInt(context.contentResolver, "high_text_contrast_enabled", 0) == 1
    }
    if (highContrastText) return@runCatching true

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        val contrast = context.getSystemService(UiModeManager::class.java)?.contrast ?: 0f
        if (contrast >= 0.5f) return@runCatching true
    }
    false
}.getOrDefault(false)

@Composable
internal fun rememberBiliHighContrastEnabled(): Boolean {
    val context = LocalContext.current
    return remember(context) { isSystemHighContrastEnabled(context) }
}

internal fun isSystemReducedTransparencyEnabled(context: Context): Boolean = runCatching {
    Settings.Global.getInt(context.contentResolver, "disable_window_blurs", 0) == 1
}.getOrDefault(false)

@Composable
internal fun rememberBiliReducedTransparencyEnabled(): Boolean {
    val context = LocalContext.current
    return remember(context) { isSystemReducedTransparencyEnabled(context) }
}

private data class BiliShadowPaintLayer(
    val paint: AndroidPaint,
    val offsetYPx: Float
)

private fun Density.shadowLayer(tint: Color, blur: Dp, offsetY: Dp) = BiliShadowPaintLayer(
    paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
        color = tint.toArgb()
        maskFilter = BlurMaskFilter(blur.toPx(), BlurMaskFilter.Blur.NORMAL)
    },
    offsetYPx = offsetY.toPx()
)

private fun Density.surfaceShadowLayers(
    colors: BiliScriptColors,
    elevated: Boolean,
    subtle: Boolean
): List<BiliShadowPaintLayer> {
    if (colors.isDark && (colors.isEditorial || !elevated)) return emptyList()
    if (colors.isEditorial) {
        val color = Color(0xFF141413).copy(alpha = if (elevated) 0.05f else 0.03f)
        return listOf(shadowLayer(color, if (elevated) 3.dp else 2.dp, 1.dp))
    }
    val base = Color(0xFF0F172A)
    if (!elevated && subtle) return listOf(shadowLayer(base.copy(alpha = 0.02f), 1.dp, 1.dp))
    if (colors.isDark) return listOf(shadowLayer(Color.Black.copy(alpha = 0.34f), 10.dp, 3.dp))
    val contact = shadowLayer(base.copy(alpha = 0.03f), 2.dp, 1.dp)
    if (!elevated) return listOf(contact)
    return listOf(shadowLayer(base.copy(alpha = 0.08f), 10.dp, 3.dp), contact)
}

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
    subtle: Boolean = false
): Modifier = then(SurfaceShadowElement(cornerRadius, elevated, subtle))

private fun Modifier.biliCircleShadow(elevated: Boolean): Modifier =
    then(SurfaceShadowElement(cornerRadius = null, elevated = elevated, subtle = false))

private data class SurfaceShadowElement(
    val cornerRadius: Dp?,
    val elevated: Boolean,
    val subtle: Boolean
) : ModifierNodeElement<SurfaceShadowNode>() {
    override fun create() = SurfaceShadowNode(this)

    override fun update(node: SurfaceShadowNode) {
        node.style = this
    }
}

private class SurfaceShadowNode(
    var style: SurfaceShadowElement
) : Modifier.Node(), DrawModifierNode, CompositionLocalConsumerModifierNode {
    private var cachedStyle: SurfaceShadowElement? = null
    private var cachedDensity = 0f
    private var cachedColors: BiliScriptColors? = null
    private var layers = emptyList<BiliShadowPaintLayer>()

    override fun ContentDrawScope.draw() {
        val colors = currentValueOf(LocalBiliScriptColors)
        if (cachedColors !== colors || cachedDensity != density || cachedStyle != style) {
            layers = surfaceShadowLayers(colors, style.elevated, style.subtle)
            cachedColors = colors
            cachedDensity = density
            cachedStyle = style
        }
        if (layers.isNotEmpty()) {
            val cornerPx = style.cornerRadius?.toPx()
            val canvas = drawContext.canvas.nativeCanvas
            for (layer in layers) {
                val y = layer.offsetYPx
                if (cornerPx == null) {
                    canvas.drawCircle(size.width / 2, size.height / 2 + y, size.minDimension / 2, layer.paint)
                } else {
                    canvas.drawRoundRect(0f, y, size.width, size.height + y, cornerPx, cornerPx, layer.paint)
                }
            }
        }
        drawContent()
    }
}

internal enum class BiliFloatingNavShadow {
    NONE,
    SUBTLE,
    ELEVATED
}

@Immutable
internal data class BiliFloatingNavCircleStyle(
    val containerColor: Color,
    val border: BorderStroke?,
    val iconTint: Color,
    val shadow: BiliFloatingNavShadow
)

internal fun resolveFloatingNavCircleStyle(
    colors: BiliScriptColors,
    enabled: Boolean,
    busy: Boolean,
    highContrast: Boolean = false,
    reducedTransparency: Boolean = false
): BiliFloatingNavCircleStyle {
    val trueDisabled = !enabled && !busy
    if (trueDisabled) {
        return BiliFloatingNavCircleStyle(
            containerColor = colors.surface3,
            border = null,
            iconTint = colors.textFaint,
            shadow = BiliFloatingNavShadow.NONE
        )
    }

    val degradeElevation = highContrast || reducedTransparency
    val borderWidth = if (colors.isEditorial || degradeElevation) 1.dp else 0.5.dp
    val shadow = when {
        busy -> BiliFloatingNavShadow.NONE
        degradeElevation -> BiliFloatingNavShadow.NONE
        colors.isEditorial && colors.isDark -> BiliFloatingNavShadow.NONE
        colors.isEditorial -> BiliFloatingNavShadow.SUBTLE
        else -> BiliFloatingNavShadow.ELEVATED
    }

    return BiliFloatingNavCircleStyle(
        containerColor = colors.card,
        border = BorderStroke(borderWidth, colors.border),
        iconTint = colors.textPrimary,
        shadow = shadow
    )
}

private val FLOATING_NAV_DISC_SIZE = 38.dp

@Composable
internal fun BiliFloatingNavCircleButton(
    onClick: () -> Unit,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    busy: Boolean = false,
    @DrawableRes icon: Int
) {
    val colors = BiliScriptTheme.colors
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val highContrast = rememberBiliHighContrastEnabled()
    val reducedTransparency = rememberBiliReducedTransparencyEnabled()
    val interactive = enabled && !busy
    val style = resolveFloatingNavCircleStyle(
        colors = colors,
        enabled = enabled,
        busy = busy,
        highContrast = highContrast,
        reducedTransparency = reducedTransparency
    )

    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val pressScale by animateFloatAsState(
        targetValue = if (interactive && pressed && !reducedMotion) 0.94f else 1f,
        animationSpec = if (reducedMotion) snap() else spring(dampingRatio = 0.78f, stiffness = 620f),
        label = "bili_floating_nav_circle_scale"
    )

    val shadowModifier = when (style.shadow) {
        BiliFloatingNavShadow.NONE -> Modifier
        BiliFloatingNavShadow.SUBTLE -> Modifier.biliCircleShadow(elevated = false)
        BiliFloatingNavShadow.ELEVATED -> Modifier.biliCircleShadow(elevated = true)
    }

    IconControl(
        label = contentDescription,
        interactive = interactive,
        modifier = modifier
            .sizeIn(minWidth = BiliScriptTouchMin, minHeight = BiliScriptTouchMin)
            .semantics(mergeDescendants = true) {
                this.contentDescription = contentDescription
                this.role = Role.Button
                if (busy) {
                    this.stateDescription = "处理中"
                }
            }
            .clickable(
                enabled = interactive,
                role = Role.Button,
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick
            )
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(FLOATING_NAV_DISC_SIZE)
                .graphicsLayer {
                    scaleX = pressScale
                    scaleY = pressScale
                }
                .then(shadowModifier)
                .clip(CircleShape)
                .background(style.containerColor, CircleShape)
                .then(
                    if (style.border != null) {
                        Modifier.border(style.border, CircleShape)
                    } else {
                        Modifier
                    }
                )
        ) {
            if (interactive && pressed) {
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .background(colors.hoverFill, CircleShape)
                )
            }
            if (busy) {
                CircularProgressIndicator(
                    modifier = Modifier.size(18.dp),
                    strokeWidth = 2.dp,
                    color = colors.accent
                )
            } else {
                Icon(
                    painter = painterResource(icon),
                    contentDescription = null,
                    tint = style.iconTint,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
internal fun BiliFloatingBackButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    contentDescription: String = "返回",
    enabled: Boolean = true,
    busy: Boolean = false,
    @DrawableRes icon: Int = R.drawable.ms_arrow_back
) {
    BiliFloatingNavCircleButton(
        onClick = onClick,
        contentDescription = contentDescription,
        modifier = modifier,
        enabled = enabled,
        busy = busy,
        icon = icon
    )
}

internal val BiliSubpageScrimFadeTail: Dp = 20.dp
private val SUBPAGE_HEADER_FALLBACK_HEIGHT = 56.dp

internal fun biliSubpageScrimColorStops(containerColor: Color): Array<Pair<Float, Color>> = arrayOf(
    0.0f to containerColor,
    0.34f to containerColor,
    0.52f to containerColor.copy(alpha = containerColor.alpha * 0.94f),
    0.70f to containerColor.copy(alpha = containerColor.alpha * 0.72f),
    0.86f to containerColor.copy(alpha = containerColor.alpha * 0.34f),
    1.0f to containerColor.copy(alpha = 0f)
)

internal fun calculateTopOverlayBringIntoViewDistance(
    offset: Float,
    size: Float,
    containerSize: Float,
    topInsetPx: Float,
    delegate: (offset: Float, size: Float, containerSize: Float) -> Float
): Float {
    val safeTopInset = topInsetPx.coerceAtLeast(0f)
    if (safeTopInset <= 0f || containerSize <= safeTopInset) {
        return delegate(offset, size, containerSize)
    }
    return delegate(
        offset - safeTopInset,
        size,
        containerSize - safeTopInset
    )
}

internal class BiliTopOverlayBringIntoViewSpec(
    private val topInsetPx: Float,
    private val delegate: BringIntoViewSpec
) : BringIntoViewSpec {
    override fun calculateScrollDistance(
        offset: Float,
        size: Float,
        containerSize: Float
    ): Float = calculateTopOverlayBringIntoViewDistance(
        offset = offset,
        size = size,
        containerSize = containerSize,
        topInsetPx = topInsetPx,
        delegate = delegate::calculateScrollDistance
    )
}

@Composable
internal fun Modifier.safeTopPadding(): Modifier =
    windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))

@Composable
internal fun Modifier.biliCanvasMist(background: Color = BiliScriptTheme.colors.canvas): Modifier {
    val colors = BiliScriptTheme.colors
    if (colors.isEditorial || background != colors.canvas ||
        rememberBiliHighContrastEnabled() || rememberBiliReducedTransparencyEnabled()
    ) return this
    return drawWithCache {
        val mist = Brush.verticalGradient(listOf(colors.mistTop, background), endY = 200.dp.toPx())
        onDrawBehind { drawRect(mist) }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun BiliSubpageScaffold(
    title: String,
    isScrolled: Boolean,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    backButtonTestTag: String? = null,
    backContentDescription: String = "返回",
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    applyStatusBarPadding: Boolean = true,
    titleStyle: TextStyle = MaterialTheme.typography.titleLarge,
    containerColor: Color = BiliScriptTheme.colors.canvas,
    bottomBar: (@Composable () -> Unit)? = null,
    content: @Composable (topOverlayPadding: Dp) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val reducedMotion = rememberBiliReducedMotionEnabled()
    val highContrast = rememberBiliHighContrastEnabled()

    val statusBarTopFallback = if (applyStatusBarPadding) {
        WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding()
    } else {
        0.dp
    }
    val initialTopBarHeightDp = statusBarTopFallback + SUBPAGE_HEADER_FALLBACK_HEIGHT
    var measuredTopBarHeightPx by remember(applyStatusBarPadding) { mutableIntStateOf(0) }
    val topOverlayPadding = if (measuredTopBarHeightPx > 0) {
        with(density) { measuredTopBarHeightPx.toDp() }
    } else {
        initialTopBarHeightDp
    }

    val topBarHeightPx = if (measuredTopBarHeightPx > 0) {
        measuredTopBarHeightPx.toFloat()
    } else {
        with(density) { initialTopBarHeightDp.toPx() }
    }
    val fadeTailPx = with(density) { BiliSubpageScrimFadeTail.toPx() }
    val parentBringIntoViewSpec = LocalBringIntoViewSpec.current
    val overlayBringIntoViewSpec = remember(parentBringIntoViewSpec, topBarHeightPx, fadeTailPx) {
        BiliTopOverlayBringIntoViewSpec(
            topInsetPx = topBarHeightPx + fadeTailPx,
            delegate = parentBringIntoViewSpec
        )
    }

    val scrimAlpha by animateFloatAsState(
        targetValue = if (isScrolled) 1f else 0f,
        animationSpec = if (reducedMotion) snap() else tween(durationMillis = 160),
        label = "bili_subpage_scrim_alpha"
    )
    val scrimBrush = remember(containerColor) {
        Brush.verticalGradient(colorStops = biliSubpageScrimColorStops(containerColor))
    }

    val resolvedLeading: (@Composable () -> Unit)? = leading ?: onBack?.let { backAction ->
        {
            BiliFloatingBackButton(
                onClick = backAction,
                contentDescription = backContentDescription,
                modifier = if (!backButtonTestTag.isNullOrEmpty()) {
                    Modifier.testTag(backButtonTestTag)
                } else {
                    Modifier
                }
            )
        }
    }

    Surface(
        modifier = modifier.fillMaxSize(),
        color = containerColor,
        contentColor = colors.textPrimary,
        tonalElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxSize().biliCanvasMist(containerColor)) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .semantics { isTraversalGroup = true }
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    CompositionLocalProvider(LocalBringIntoViewSpec provides overlayBringIntoViewSpec) {
                        content(topOverlayPadding)
                    }
                }

                Box(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .semantics {
                            isTraversalGroup = true
                            traversalIndex = -1f
                        }
                ) {
                    Spacer(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(
                                if (highContrast) {
                                    topOverlayPadding
                                } else {
                                    topOverlayPadding + BiliSubpageScrimFadeTail
                                }
                            )
                            .drawBehind {
                                if (scrimAlpha <= 0.001f) return@drawBehind
                                if (highContrast) {
                                    drawRect(
                                        color = containerColor,
                                        alpha = scrimAlpha
                                    )
                                    val dividerPx = 1.dp.toPx()
                                    drawRect(
                                        color = colors.border,
                                        topLeft = Offset(0f, size.height - dividerPx),
                                        size = Size(size.width, dividerPx),
                                        alpha = scrimAlpha
                                    )
                                } else {
                                    drawRect(
                                        brush = scrimBrush,
                                        alpha = scrimAlpha
                                    )
                                }
                            }
                    )

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .onSizeChanged { size ->
                                if (size.height > 0 && size.height != measuredTopBarHeightPx) {
                                    measuredTopBarHeightPx = size.height
                                }
                            }
                            .then(if (applyStatusBarPadding) Modifier.safeTopPadding() else Modifier)
                            .heightIn(min = BiliScriptTouchMin + BiliScriptSpacing.detail * 2)
                            .padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail)
                    ) {
                        if (resolvedLeading != null) {
                            Box(
                                modifier = Modifier.align(Alignment.CenterStart),
                                contentAlignment = Alignment.CenterStart
                            ) {
                                resolvedLeading()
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
                                .padding(horizontal = 64.dp)
                                .semantics { heading() }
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
            }

            bottomBar?.invoke()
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
            .then(if (applyStatusBarPadding) Modifier.safeTopPadding() else Modifier)
            .heightIn(min = BiliScriptTouchMin + BiliScriptSpacing.detail * 2)
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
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
                .padding(horizontal = if (hasActions) BiliScriptTouchMin + BiliScriptSpacing.related else BiliScriptSpacing.gutterCompact)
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
    // 草稿由调用方恢复，密钥不能随 Activity 一起保存。
    val field = remember { BoundTextField(value) }
    val onChange by rememberUpdatedState(onValueChange)
    LaunchedEffect(value) { field.replace(value) }
    LaunchedEffect(field) {
        snapshotFlow { field.state.text.toString() }.collect { field.publish(onChange) }
    }
    // Activity 可能在最后一次编辑通知送达前就开始保存状态。
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { field.publish(onChange) }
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
            .biliSurfaceShadow(cornerRadius = radius, subtle = true),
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
    val border = if (subtle && !rememberBiliHighContrastEnabled()) null else biliSurfaceBorder(colors)
    val decoratedModifier = modifier.biliSurfaceShadow(
        cornerRadius = radius,
        elevated = elevated,
        subtle = subtle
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
internal fun BiliAppIcon(modifier: Modifier = Modifier) {
    Image(
        painter = painterResource(R.drawable.ic_launcher_foreground),
        contentDescription = null,
        modifier = modifier.size(64.dp).background(Color.White, MaterialTheme.shapes.large).padding(2.dp)
    )
}

@Composable
internal fun BiliSegmentedListItem(
    index: Int,
    count: Int,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    subtitle: String = "",
    leadingContent: (@Composable () -> Unit)? = null,
    trailingContent: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    SegmentedListItem(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        enabled = enabled,
        shapes = ListItemDefaults.segmentedShapes(index, count),
        colors = ListItemDefaults.segmentedColors(
            containerColor = colors.card,
            leadingContentColor = colors.tintedAccentText,
            trailingContentColor = colors.textSecondary,
            disabledContainerColor = colors.card,
            disabledContentColor = colors.textFaint,
            disabledLeadingContentColor = colors.textFaint,
            disabledTrailingContentColor = colors.textFaint
        ),
        leadingContent = leadingContent,
        trailingContent = trailingContent,
        supportingContent = if (subtitle.isBlank()) null else {
            { Text(subtitle, style = MaterialTheme.typography.bodySmall) }
        }
    ) {
        Text(title, style = MaterialTheme.typography.bodyLargeEmphasized)
    }
}

private val ControlTouchMin = 48.dp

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
            style = if (minHeight >= ButtonDefaults.MediumContainerHeight) {
                MaterialTheme.typography.bodyLargeEmphasized
            } else {
                MaterialTheme.typography.labelLargeEmphasized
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
    val label: String
)

internal val readerPaletteOptions = listOf(
    BiliSegmentOption(ReaderPalette.FLYME, "蓝雾玻璃"),
    BiliSegmentOption(ReaderPalette.EDITORIAL, "数字刊物")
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
    role: Role = Role.RadioButton,
    backdropColor: Color = BiliScriptTheme.colors.card,
    indicatorColor: Color = BiliScriptTheme.colors.accentSoft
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
                .clip(itemShape)
                .selectable(
                    selected = isSelected,
                    enabled = enabled,
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    role = role,
                    onClick = onTap
                )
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

private val InsetSliderDiameter = 30.dp

@Composable
private fun InsetSliderTrack(state: SliderState, enabled: Boolean) {
    val colors = BiliScriptTheme.colors
    val background = if (colors.isDark) colors.surface3 else colors.surface2
    val fill = if (enabled) colors.accent else colors.textFaint.copy(alpha = 0.35f)
    Spacer(
        Modifier.fillMaxWidth().height(InsetSliderDiameter).drawBehind {
            // Material 的轨道只覆盖滑块中心可移动的范围，两端各补半个滑块。
            val radius = size.height / 2
            val corners = CornerRadius(radius)
            val width = size.width + size.height
            val filled = size.height + size.width * state.coercedValueAsFraction
            val start = if (layoutDirection == LayoutDirection.Rtl) width - filled else 0f
            drawRoundRect(background, Offset(-radius, 0f), Size(width, size.height), corners)
            drawRoundRect(fill, Offset(start - radius, 0f), Size(filled, size.height), corners)
        }
    )
}

@Composable
internal fun BiliSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    valueRange: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    steps: Int = 0,
    insetThumb: Boolean = false,
    onValueChangeFinished: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val state = remember(steps, valueRange) {
        // 导入的字号可以落在两档之间，仅用户操作时吸附到刻度。
        SliderState(value, steps, valueRange).apply { shouldAutoSnap = false }
    }
    state.value = value.coerceIn(valueRange)
    val midpoint = (valueRange.start + valueRange.endInclusive) / 2
    val interactionSource = remember { MutableInteractionSource() }
    val sliderColors = SliderDefaults.colors(
        activeTrackColor = colors.accent,
        inactiveTrackColor = colors.surface3,
        activeTickColor = colors.onAccent,
        inactiveTickColor = colors.textFaint
    )

    Slider(
        state = state,
        onValueChange = { next ->
            if (steps > 0 || (value < midpoint) != (next < midpoint)) {
                haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
            }
            onValueChange(next)
        },
        enabled = enabled,
        onValueChangeFinished = onValueChangeFinished,
        modifier = modifier.fillMaxWidth()
            .pointerHoverIcon(if (enabled) PointerIcon(android.view.PointerIcon.TYPE_GRAB) else PointerIcon.Default),
        interactionSource = interactionSource,
        colors = sliderColors,
        thumb = {
            // Slider 用滑块柄与轨道的实际高度决定手势区域，外层最小尺寸只会增加留白。
            val thumb = Modifier.height(ControlTouchMin).wrapContentHeight()
            if (insetThumb) {
                Spacer(
                    thumb.size(InsetSliderDiameter).padding(BiliScriptSpacing.detail)
                        .background(if (enabled) Color.White else colors.card, CircleShape)
                )
            } else {
                SliderDefaults.Thumb(
                    interactionSource = interactionSource,
                    isVertical = false,
                    modifier = thumb,
                    colors = sliderColors,
                    enabled = enabled
                )
            }
        },
        track = {
            if (insetThumb) InsetSliderTrack(it, enabled)
            else SliderDefaults.Track(sliderState = it, enabled = enabled, colors = sliderColors)
        }
    )
}

internal fun HapticFeedback.performToggleFeedback(checked: Boolean) {
    performHapticFeedback(if (checked) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
}

@Composable
internal fun BiliSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val highContrast = rememberBiliHighContrastEnabled()
    val offTrack = if (highContrast) colors.textFaint else colors.textFaint.copy(alpha = 0.37f).compositeOver(colors.card)
    val interactionSource = remember { MutableInteractionSource() }
    val toggle = if (onCheckedChange == null) Modifier else {
        Modifier.sizeIn(minWidth = ControlTouchMin, minHeight = ControlTouchMin).toggleable(
            value = checked,
            enabled = enabled,
            role = Role.Switch,
            interactionSource = interactionSource
        ) { next ->
            haptic.performToggleFeedback(next)
            onCheckedChange(next)
        }
    }
    val progress by animateFloatAsState(
        targetValue = if (checked) 1f else 0f,
        animationSpec = if (rememberBiliReducedMotionEnabled()) snap() else tween(160),
        label = "switch"
    )
    val focused by interactionSource.collectIsFocusedAsState()
    val trackWidth = 40.dp
    val trackHeight = 24.dp
    val thumbSize = 20.8.dp
    val thumb = when {
        !enabled -> colors.textFaint
        !highContrast -> Color.White
        checked -> colors.onAccent
        colors.isDark -> colors.canvas
        else -> Color.White
    }
    Box(
        modifier = modifier.then(toggle),
        contentAlignment = Alignment.Center
    ) {
        Box(
            Modifier.size(trackWidth, trackHeight)
                .background(if (enabled) lerp(offTrack, colors.accent, progress) else colors.surface3, CircleShape)
                .then(if (focused) Modifier.border(2.dp, colors.textPrimary, CircleShape) else Modifier)
                .padding((trackHeight - thumbSize) / 2)
        ) {
            Spacer(
                Modifier.offset(x = (trackWidth - trackHeight) * progress)
                    .size(thumbSize)
                    .biliCircleShadow(elevated = false)
                    .background(thumb, CircleShape)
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
            style = BiliScriptTheme.typography.sectionLabel,
            color = colors.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        if (trailing != null) {
            Spacer(modifier = Modifier.width(BiliScriptSpacing.related))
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
internal fun BiliConfirmDialog(
    title: String,
    message: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    dismissLabel: String = "取消",
    destructive: Boolean = false,
    busy: Boolean = false,
    onDismissRequest: (() -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    AlertDialog(
        modifier = modifier,
        onDismissRequest = {
            if (!busy) {
                if (onDismissRequest != null) onDismissRequest() else onDismiss()
            }
        },
        shape = MaterialTheme.shapes.extraLargeIncreased,
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmallEmphasized,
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
