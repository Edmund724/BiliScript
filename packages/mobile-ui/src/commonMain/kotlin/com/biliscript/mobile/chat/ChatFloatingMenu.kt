package com.biliscript.mobile.chat

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.LocalVisualPreferences
import com.biliscript.mobile.theme.biliVerticalScroll

internal val LocalChatMenuShadow = staticCompositionLocalOf<@Composable (Dp, Shadow, Shadow) -> Modifier> {
    { corner, ambient, contact ->
        val shape = RoundedCornerShape(corner)
        Modifier.dropShadow(shape, ambient).dropShadow(shape, contact)
    }
}

private val FloatingMenuShadowPadHorizontal = 22.dp
private val FloatingMenuShadowPadTop = 22.dp
private val FloatingMenuShadowPadBottom = 26.dp

@Composable
internal fun ChatFloatingMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 20.dp,
    preferEndAligned: Boolean = false,
    verticalGap: Dp = BiliScriptSpacing.detail,
    content: @Composable ColumnScope.() -> Unit
) {
    val expandedState = remember { MutableTransitionState(false) }
    expandedState.targetState = expanded
    if (!expandedState.currentState && !expandedState.targetState) return

    val colors = BiliScriptTheme.colors
    val density = LocalDensity.current
    val reducedMotion = LocalVisualPreferences.current.reducedMotion
    val highContrast = LocalVisualPreferences.current.highContrast
    val glass = !colors.isEditorial && !highContrast && !LocalVisualPreferences.current.reducedTransparency

    var transformOrigin by remember(preferEndAligned) {
        mutableStateOf(TransformOrigin(if (preferEndAligned) 0.88f else 0.12f, 0.92f))
    }

    val transition = rememberTransition(expandedState, label = "ChatFloatingMenu")
    val scale by transition.animateFloat(
        transitionSpec = {
            if (reducedMotion) {
                snap()
            } else if (false isTransitioningTo true) {
                tween(durationMillis = 130, easing = FastOutSlowInEasing)
            } else {
                tween(durationMillis = 75, easing = LinearOutSlowInEasing)
            }
        },
        label = "ChatFloatingMenuScale"
    ) { isExpanded ->
        if (isExpanded || reducedMotion) 1f else 0.94f
    }
    val alpha by transition.animateFloat(
        transitionSpec = {
            if (reducedMotion) {
                snap()
            } else if (false isTransitioningTo true) {
                tween(durationMillis = 100, easing = LinearOutSlowInEasing)
            } else {
                tween(durationMillis = 75, easing = LinearOutSlowInEasing)
            }
        },
        label = "ChatFloatingMenuAlpha"
    ) { isExpanded ->
        if (isExpanded) 1f else 0f
    }

    val shadowPadHPx = with(density) { FloatingMenuShadowPadHorizontal.roundToPx() }
    val shadowPadTopPx = with(density) { FloatingMenuShadowPadTop.roundToPx() }
    val shadowPadBottomPx = with(density) { FloatingMenuShadowPadBottom.roundToPx() }
    val verticalGapPx = with(density) { verticalGap.roundToPx() }

    val positionProvider = remember(
        shadowPadHPx,
        shadowPadTopPx,
        shadowPadBottomPx,
        verticalGapPx,
        preferEndAligned
    ) {
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize
            ): IntOffset {
                val cardW = (popupContentSize.width - shadowPadHPx * 2).coerceAtLeast(0)
                val cardH = (popupContentSize.height - shadowPadTopPx - shadowPadBottomPx).coerceAtLeast(0)

                val minCardLeft = shadowPadHPx
                val maxCardLeft = (windowSize.width - cardW - shadowPadHPx).coerceAtLeast(minCardLeft)
                val alignEnd = if (layoutDirection == LayoutDirection.Rtl) !preferEndAligned else preferEndAligned
                val desiredCardLeft = if (alignEnd) {
                    anchorBounds.right - cardW
                } else {
                    anchorBounds.left
                }
                val cardLeft = desiredCardLeft.coerceIn(minCardLeft, maxCardLeft)

                val minCardTop = shadowPadTopPx
                val maxCardTop = (windowSize.height - cardH - shadowPadBottomPx).coerceAtLeast(minCardTop)
                val aboveCardTop = anchorBounds.top - verticalGapPx - cardH
                val belowCardTop = anchorBounds.bottom + verticalGapPx
                val placedAbove = aboveCardTop >= minCardTop || belowCardTop + cardH + shadowPadBottomPx > windowSize.height
                val cardTop = (if (placedAbove) aboveCardTop else belowCardTop).coerceIn(minCardTop, maxCardTop)

                val pivotX = if (alignEnd) 0.88f else 0.12f
                val pivotY = if (placedAbove) 0.92f else 0.08f
                val nextOrigin = TransformOrigin(pivotX, pivotY)
                if (transformOrigin != nextOrigin) {
                    transformOrigin = nextOrigin
                }

                val popupX = (cardLeft - shadowPadHPx).coerceIn(
                    0,
                    (windowSize.width - popupContentSize.width).coerceAtLeast(0)
                )
                val popupY = (cardTop - shadowPadTopPx).coerceIn(
                    0,
                    (windowSize.height - popupContentSize.height).coerceAtLeast(0)
                )
                return IntOffset(popupX, popupY)
            }
        }
    }

    val ambientColor = when {
        colors.isDark && colors.isEditorial -> Color.Black.copy(alpha = 0.36f)
        colors.isDark -> Color.Black.copy(alpha = 0.44f)
        colors.isEditorial -> Color(0xFF141413).copy(alpha = 0.09f)
        else -> Color(0xFF0F172A).copy(alpha = 0.13f)
    }
    val contactColor = when {
        colors.isDark && colors.isEditorial -> Color.Black.copy(alpha = 0.22f)
        colors.isDark -> Color.Black.copy(alpha = 0.28f)
        colors.isEditorial -> Color(0xFF141413).copy(alpha = 0.05f)
        else -> Color(0xFF0F172A).copy(alpha = 0.08f)
    }
    val shadow = if (highContrast) Modifier else LocalChatMenuShadow.current(
        cornerRadius,
        Shadow(radius = if (colors.isEditorial) 12.dp else 15.dp, color = ambientColor, spread = if (colors.isEditorial) 0.dp else 0.5.dp),
        Shadow(radius = if (colors.isEditorial) 5.dp else 6.dp, color = contactColor, offset = DpOffset(0.dp, if (colors.isEditorial) 1.5.dp else 2.dp))
    )
    val cardBorder = when {
        highContrast -> BorderStroke(1.dp, colors.textPrimary)
        !glass -> BorderStroke(1.dp, colors.border)
        else -> BorderStroke(
            1.dp,
            Brush.verticalGradient(
                listOf(Color.White.copy(alpha = if (colors.isDark) 0.16f else 0.80f), colors.pillTrackBorder)
            )
        )
    }

    Popup(
        popupPositionProvider = positionProvider,
        onDismissRequest = onDismissRequest,
        properties = PopupProperties(
            focusable = true,
            dismissOnBackPress = true,
            dismissOnClickOutside = true
        )
    ) {
        Box(
            modifier = Modifier
                .pointerInput(onDismissRequest) {
                    detectTapGestures { onDismissRequest() }
                }
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    this.alpha = alpha
                    this.transformOrigin = transformOrigin
                }
                .padding(
                    start = FloatingMenuShadowPadHorizontal,
                    top = FloatingMenuShadowPadTop,
                    end = FloatingMenuShadowPadHorizontal,
                    bottom = FloatingMenuShadowPadBottom
                )
        ) {
            Box(
                modifier = shadow
                    .pointerInput(Unit) {
                        detectTapGestures { /* Keep taps inside card from hitting outer shadow dismiss */ }
                    }
            ) {
                Surface(
                    shape = RoundedCornerShape(cornerRadius),
                    color = if (glass) colors.elevated.copy(alpha = 0.96f) else colors.elevated,
                    border = cardBorder,
                    tonalElevation = 0.dp,
                    shadowElevation = 0.dp
                ) {
                    Column(
                        modifier = modifier
                            .width(IntrinsicSize.Max)
                            .biliVerticalScroll(compact = true)
                            .padding(vertical = BiliScriptSpacing.related),
                        content = content
                    )
                }
            }
        }
    }
}
