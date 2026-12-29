package com.biliscript.mobile.richmedia

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.SourceCopyButton
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.codeTextStyle

const val TAG_RICH_MEDIA_SKELETON = "rich_media_skeleton"
const val TAG_RICH_MEDIA_IMAGE = "rich_media_image"
const val TAG_RICH_MEDIA_EXPAND = "rich_media_expand"
const val TAG_RICH_MEDIA_FALLBACK = "rich_media_fallback"

internal class NativeDiagram(
    val label: String,
    val aspectRatio: Float,
    val content: @Composable (Modifier) -> Unit
)

@Composable
fun RichMediaBlockCard(spec: RichMediaBlockSpec, modifier: Modifier = Modifier) {
    val colors = BiliScriptTheme.colors
    if (spec.kind == RichMediaKind.MATH) {
        if (spec.closed) {
            MathBlock(spec.source, modifier)
        } else {
            Text(
                text = spec.source.ifBlank { "…" },
                modifier = modifier.fillMaxWidth().testTag(TAG_RICH_MEDIA_SKELETON),
                textAlign = TextAlign.Center,
                style = codeTextStyle(MaterialTheme.typography.bodySmall),
                color = colors.textSecondary,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis
            )
        }
        return
    }

    val diagram = when {
        !spec.closed -> null
        spec.kind == RichMediaKind.MERMAID -> rememberMermaidDiagram(spec.source)
        else -> rememberSvgPainter(spec.source)?.let { painter ->
            NativeDiagram("矢量图", painter.intrinsicSize.width / painter.intrinsicSize.height) {
                Image(painter, contentDescription = null, modifier = it)
            }
        }
    }
    val format = if (spec.kind == RichMediaKind.MERMAID) "Mermaid" else "SVG"
    var fullscreen by remember(spec) { mutableStateOf(false) }
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = colors.cardRadius)
            .testTag("rich_media_card_${spec.kind.wireName()}"),
        shape = RoundedCornerShape(colors.cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors)
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = BiliScriptSpacing.detail),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (diagram == null) {
                    Box(Modifier.weight(1f).padding(start = BiliScriptSpacing.detail)) {
                        BiliStatusDot(
                            label = if (spec.closed) "$format 无法渲染，已显示源码" else "$format 生成中",
                            tone = if (spec.closed) BiliStatusTone.WARN else BiliStatusTone.NEUTRAL
                        )
                    }
                }
                if (spec.source.isNotBlank()) SourceCopyButton(spec.source, format, "复制 $format 源码")
                if (diagram != null) {
                    BiliTouchIconButton(
                        onClick = { fullscreen = true },
                        contentDescription = "全屏查看${diagram.label}",
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag(TAG_RICH_MEDIA_EXPAND)
                    ) {
                        Icon(imageVector = ReaderIcons.openInFull, contentDescription = null)
                    }
                }
            }
            if (diagram == null) {
                Text(
                    text = spec.source.ifBlank { "…" },
                    modifier = Modifier.fillMaxWidth()
                        .testTag(if (spec.closed) TAG_RICH_MEDIA_FALLBACK else TAG_RICH_MEDIA_SKELETON)
                        .padding(start = BiliScriptSpacing.item, end = BiliScriptSpacing.item, bottom = BiliScriptSpacing.item),
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textSecondary,
                    maxLines = 8,
                    overflow = TextOverflow.Ellipsis
                )
            } else {
                Box(
                    Modifier.fillMaxWidth()
                        .heightIn(max = 360.dp)
                        .aspectRatio(diagram.aspectRatio.coerceIn(0.2f, 8f))
                        .clickable(role = Role.Button, onClickLabel = "全屏查看${diagram.label}") { fullscreen = true }
                        .semantics { contentDescription = diagram.label }
                        .testTag(TAG_RICH_MEDIA_IMAGE)
                ) {
                    diagram.content(Modifier.fillMaxSize())
                }
            }
        }
    }
    if (fullscreen && diagram != null) {
        FullscreenRichMediaDialog(diagram, onDismiss = { fullscreen = false })
    }
}
