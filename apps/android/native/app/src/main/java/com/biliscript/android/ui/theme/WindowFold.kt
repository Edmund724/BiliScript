package com.biliscript.android.ui.theme

import androidx.compose.foundation.layout.absolutePadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntRect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import com.biliscript.android.ui.navigation.findActivity
import kotlinx.coroutines.flow.map

internal data class WindowFold(val bounds: IntRect, val vertical: Boolean)

internal val LocalWindowFold = staticCompositionLocalOf<WindowFold?> { null }

@Composable
internal fun rememberWindowFold(): WindowFold? {
    val activity = LocalContext.current.findActivity() ?: return null
    val layout = remember(activity) {
        WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).map { info ->
            info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull {
                it.isSeparating || it.occlusionType == FoldingFeature.OcclusionType.FULL
            }?.let { fold ->
                val rect = fold.bounds
                WindowFold(
                    IntRect(rect.left, rect.top, rect.right, rect.bottom),
                    fold.orientation == FoldingFeature.Orientation.VERTICAL
                )
            }
        }
    }
    val fold by layout.collectAsStateWithLifecycle(initialValue = null)
    return fold
}

// 仅用于边到边的窗口根布局。阅读器双栏另外按其局部坐标对齐纵向铰链。
@Composable
internal fun Modifier.avoidWindowFold(spanVertical: Boolean = false): Modifier {
    val fold = LocalWindowFold.current ?: return this
    val bounds = fold.bounds
    val window = androidx.compose.ui.platform.LocalWindowInfo.current.containerSize
    return with(LocalDensity.current) {
        when {
            fold.vertical && spanVertical -> this@avoidWindowFold
            fold.vertical && bounds.left > window.width - bounds.right ->
                absolutePadding(right = (window.width - bounds.left).coerceAtLeast(0).toDp())
            fold.vertical -> absolutePadding(left = bounds.right.toDp())
            bounds.top > window.height - bounds.bottom ->
                absolutePadding(bottom = (window.height - bounds.top).coerceAtLeast(0).toDp())
            else -> absolutePadding(top = bounds.bottom.toDp())
        }
    }
}
