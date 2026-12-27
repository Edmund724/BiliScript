package com.biliscript.android.ui.theme

import android.app.UiModeManager
import android.content.Context
import android.graphics.BlurMaskFilter
import android.graphics.Paint as AndroidPaint
import android.os.Build
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.mobile.theme.BiliScriptColors
import com.biliscript.mobile.theme.LocalBiliScriptColors
import com.biliscript.mobile.theme.surfaceShadows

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

internal fun Modifier.biliSurfaceShadow(
    cornerRadius: Dp,
    elevated: Boolean = false,
    subtle: Boolean = false
): Modifier = then(SurfaceShadowElement(cornerRadius, elevated, subtle))

internal fun Modifier.biliCircleShadow(elevated: Boolean): Modifier =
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
            layers = colors.surfaceShadows(style.elevated, style.subtle).map {
                shadowLayer(it.color, it.radius, it.offset.y)
            }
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
