package com.biliscript.android.ui.richmedia

import android.graphics.Bitmap
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.R
import com.biliscript.android.ui.SourceCopyButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.codeTextStyle

const val TAG_RICH_MEDIA_SKELETON = "rich_media_skeleton"
const val TAG_RICH_MEDIA_IMAGE = "rich_media_image"
const val TAG_RICH_MEDIA_EXPAND = "rich_media_expand"
const val TAG_RICH_MEDIA_FALLBACK = "rich_media_fallback"

private sealed interface RichMediaRenderState {
    data object Loading : RichMediaRenderState
    data class Ready(val bitmap: Bitmap) : RichMediaRenderState
    data object Failed : RichMediaRenderState
}

@Composable
fun RichMediaBlockCard(
    spec: RichMediaBlockSpec,
    modifier: Modifier = Modifier,
    onOpenFullscreen: ((Bitmap, RichMediaBlockSpec) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val cardRadius = colors.cardRadius
    val cardShape = RoundedCornerShape(cardRadius)
    val cardBorder = biliSurfaceBorder(colors = colors)

    if (!spec.closed) {
        Box(modifier = modifier.fillMaxWidth()) {
            StreamingRichMediaSkeleton(
                spec = spec,
                shape = cardShape,
                border = cardBorder
            )
        }
        return
    }

    val context = LocalContext.current
    val density = LocalDensity.current
    val themeSnapshot = rememberRichMediaThemeSnapshot()
    var fullscreenBitmap by remember { mutableStateOf<Bitmap?>(null) }

    BoxWithConstraints(modifier = modifier.fillMaxWidth()) {
        val widthPx = with(density) {
            val rawWidth = if (constraints.hasBoundedWidth && constraints.maxWidth > 0) {
                constraints.maxWidth
            } else {
                320.dp.roundToPx()
            }
            rawWidth.coerceIn(120, RichMediaSandboxEngine.MAX_CAPTURE_WIDTH_PX)
        }

        val cacheKey = remember(spec, widthPx, themeSnapshot) {
            RichMediaSandboxEngine.cache.buildCacheKey(spec, widthPx, themeSnapshot)
        }

        var renderState by remember(cacheKey) {
            val cached = RichMediaSandboxEngine.cache.get(cacheKey)
            mutableStateOf<RichMediaRenderState>(
                if (cached != null) RichMediaRenderState.Ready(cached) else RichMediaRenderState.Loading
            )
        }

        LaunchedEffect(cacheKey) {
            if (renderState is RichMediaRenderState.Ready) {
                return@LaunchedEffect
            }
            val result = RichMediaSandboxEngine.renderSnapshot(
                context = context,
                spec = spec,
                widthPx = widthPx,
                theme = themeSnapshot
            )
            renderState = result.fold(
                onSuccess = { RichMediaRenderState.Ready(it) },
                onFailure = { RichMediaRenderState.Failed }
            )
        }

        val state = renderState
        if (state is RichMediaRenderState.Loading) {
            StreamingRichMediaSkeleton(spec, cardShape, cardBorder, statusLabel = "渲染中")
            return@BoxWithConstraints
        }

        val bitmap = (state as? RichMediaRenderState.Ready)?.bitmap
        if (spec.kind == RichMediaKind.MATH) {
            if (bitmap == null) {
                RichMediaFallback(spec)
            } else {
                Image(
                    bitmap = bitmap.asImageBitmap(),
                    contentDescription = "公式 ${spec.source}",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(bitmap.width.toFloat() / bitmap.height)
                        .testTag(TAG_RICH_MEDIA_IMAGE)
                )
            }
            return@BoxWithConstraints
        }

        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .biliSurfaceShadow(cornerRadius = cardRadius)
                .testTag("rich_media_card_${spec.kind.wireName()}"),
            shape = cardShape,
            color = colors.card,
            contentColor = colors.textPrimary,
            border = cardBorder
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                val openAction = { image: Bitmap ->
                    if (onOpenFullscreen != null) onOpenFullscreen(image, spec) else fullscreenBitmap = image
                }
                if (spec.kind == RichMediaKind.MERMAID && spec.source.isNotBlank()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = BiliScriptSpacing.detail),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        SourceCopyButton(spec.source, "Mermaid", "复制 Mermaid 源码")
                        if (bitmap != null) ExpandGraphicButton(spec) { openAction(bitmap) }
                    }
                }
                if (bitmap == null) {
                    RichMediaFallback(spec, Modifier.padding(BiliScriptSpacing.item))
                    return@Column
                }
                Box(modifier = Modifier.fillMaxWidth()) {
                    Image(
                        bitmap = bitmap.asImageBitmap(),
                        contentDescription = spec.kind.displayLabel(),
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 360.dp)
                            .aspectRatio((bitmap.width.toFloat() / bitmap.height).coerceIn(0.2f, 8f))
                            .clickable(
                                role = Role.Button,
                                onClickLabel = "全屏查看${spec.kind.displayLabel()}",
                                onClick = { openAction(bitmap) }
                            )
                            .testTag(TAG_RICH_MEDIA_IMAGE)
                    )
                    if (spec.kind == RichMediaKind.SVG) {
                        Box(Modifier.align(Alignment.TopEnd).padding(BiliScriptSpacing.detail)) {
                            ExpandGraphicButton(spec) { openAction(bitmap) }
                        }
                    }
                }
            }
        }
    }

    val dialogBitmap = fullscreenBitmap
    if (dialogBitmap != null) {
        FullscreenRichMediaDialog(
            bitmap = dialogBitmap,
            title = spec.kind.displayLabel(),
            onDismiss = { fullscreenBitmap = null }
        )
    }
}

@Composable
private fun ExpandGraphicButton(spec: RichMediaBlockSpec, onClick: () -> Unit) {
    BiliTouchIconButton(
        onClick = onClick,
        contentDescription = "全屏查看${spec.kind.displayLabel()}",
        tint = BiliScriptTheme.colors.textSecondary,
        modifier = Modifier.testTag(TAG_RICH_MEDIA_EXPAND)
    ) {
        Icon(painter = painterResource(R.drawable.ms_open_in_full), contentDescription = null)
    }
}

@Composable
private fun RichMediaFallback(spec: RichMediaBlockSpec, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxWidth().testTag(TAG_RICH_MEDIA_FALLBACK),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        BiliStatusDot(
            label = "${spec.kind.displayLabel()}渲染失败，已显示源码",
            tone = BiliStatusTone.WARN
        )
        Text(
            text = spec.source,
            style = codeTextStyle(MaterialTheme.typography.bodySmall),
            color = BiliScriptTheme.colors.textSecondary,
            maxLines = 8,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun StreamingRichMediaSkeleton(
    spec: RichMediaBlockSpec,
    shape: RoundedCornerShape,
    border: BorderStroke?,
    modifier: Modifier = Modifier,
    statusLabel: String = "生成中"
) {
    val colors = BiliScriptTheme.colors
    if (spec.kind == RichMediaKind.MATH) {
        Text(
            text = spec.source.ifBlank { "…" },
            modifier = modifier.fillMaxWidth().testTag(TAG_RICH_MEDIA_SKELETON),
            textAlign = TextAlign.Center,
            style = codeTextStyle(MaterialTheme.typography.bodySmall),
            color = colors.textSecondary,
            maxLines = 4,
            overflow = TextOverflow.Ellipsis
        )
        return
    }
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .height(128.dp)
            .biliSurfaceShadow(cornerRadius = colors.cardRadius)
            .testTag(TAG_RICH_MEDIA_SKELETON),
        shape = shape,
        color = colors.card,
        contentColor = colors.textPrimary,
        border = border,
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = spec.kind.displayLabel(),
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textSecondary,
                    maxLines = 1
                )
                BiliStatusDot(
                    label = statusLabel,
                    tone = BiliStatusTone.NEUTRAL
                )
            }
            val preview = spec.source.trim()
            if (preview.isNotEmpty()) {
                Text(
                    text = preview,
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis
                )
            } else {
                Spacer(
                    modifier = Modifier
                        .fillMaxWidth(0.45f)
                        .height(12.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.xs))
                        .background(colors.surface3)
                )
                Spacer(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                        .background(colors.surface2)
                )
            }
        }
    }
}
