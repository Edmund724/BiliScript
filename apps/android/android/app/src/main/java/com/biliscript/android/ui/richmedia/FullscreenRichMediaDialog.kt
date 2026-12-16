package com.biliscript.android.ui.richmedia

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlin.math.roundToInt

const val TAG_FULLSCREEN_RICH_MEDIA_DIALOG = "fullscreen_rich_media_dialog"
const val TAG_FULLSCREEN_RICH_MEDIA_CLOSE = "fullscreen_rich_media_close"
const val TAG_FULLSCREEN_RICH_MEDIA_RESET = "fullscreen_rich_media_reset"

private const val MIN_ZOOM_SCALE = 1f
private const val MAX_ZOOM_SCALE = 5f
private const val DOUBLE_TAP_ZOOM_SCALE = 2.5f

internal fun clampFullscreenPanOffset(
    candidate: Offset,
    scale: Float,
    viewportSize: IntSize
): Offset {
    if (scale <= MIN_ZOOM_SCALE || viewportSize.width <= 0 || viewportSize.height <= 0) {
        return Offset.Zero
    }
    val maxX = ((viewportSize.width * (scale - 1f)) / 2f).coerceAtLeast(0f)
    val maxY = ((viewportSize.height * (scale - 1f)) / 2f).coerceAtLeast(0f)
    return Offset(
        x = candidate.x.coerceIn(-maxX, maxX),
        y = candidate.y.coerceIn(-maxY, maxY)
    )
}

@Composable
fun FullscreenRichMediaDialog(
    bitmap: Bitmap,
    title: String,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var scale by remember { mutableFloatStateOf(MIN_ZOOM_SCALE) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var viewportSize by remember { mutableStateOf(IntSize.Zero) }

    val resetTransform = {
        scale = MIN_ZOOM_SCALE
        offset = Offset.Zero
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
    ) {
        Surface(
            modifier = Modifier
                .fillMaxSize()
                .testTag(TAG_FULLSCREEN_RICH_MEDIA_DIALOG),
            color = colors.canvas,
            contentColor = colors.textPrimary,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.detail),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .padding(start = BiliScriptSpacing.detail)
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        Text(
                            text = "${(scale * 100f).roundToInt()}%",
                            style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                            color = colors.textSecondary
                        )
                        BiliTouchIconButton(
                            onClick = resetTransform,
                            contentDescription = "重置缩放",
                            enabled = scale > 1.01f || offset != Offset.Zero,
                            modifier = Modifier.testTag(TAG_FULLSCREEN_RICH_MEDIA_RESET)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.RestartAlt,
                                contentDescription = null
                            )
                        }
                        BiliTouchIconButton(
                            onClick = onDismiss,
                            contentDescription = "关闭全屏预览",
                            modifier = Modifier.testTag(TAG_FULLSCREEN_RICH_MEDIA_CLOSE)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Close,
                                contentDescription = null
                            )
                        }
                    }
                }
                HorizontalDivider(thickness = 1.dp, color = colors.border)
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxSize()
                        .background(colors.canvas)
                        .onSizeChanged { newSize ->
                            viewportSize = newSize
                            offset = clampFullscreenPanOffset(offset, scale, newSize)
                        }
                        .pointerInput(Unit) {
                            detectTapGestures(
                                onDoubleTap = {
                                    if (scale > 1.05f) {
                                        resetTransform()
                                    } else {
                                        scale = DOUBLE_TAP_ZOOM_SCALE
                                        offset = Offset.Zero
                                    }
                                }
                            )
                        }
                        .pointerInput(Unit) {
                            detectTransformGestures { _, pan, zoom, _ ->
                                val nextScale = (scale * zoom).coerceIn(MIN_ZOOM_SCALE, MAX_ZOOM_SCALE)
                                val nextOffset = if (nextScale <= MIN_ZOOM_SCALE) {
                                    Offset.Zero
                                } else {
                                    clampFullscreenPanOffset(
                                        candidate = offset + pan,
                                        scale = nextScale,
                                        viewportSize = viewportSize
                                    )
                                }
                                scale = nextScale
                                offset = nextOffset
                            }
                        }
                ) {
                    Image(
                        bitmap = bitmap.asImageBitmap(),
                        contentDescription = title,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(BiliScriptSpacing.group)
                            .graphicsLayer {
                                scaleX = scale
                                scaleY = scale
                                translationX = offset.x
                                translationY = offset.y
                            }
                    )
                }
            }
        }
    }
}
