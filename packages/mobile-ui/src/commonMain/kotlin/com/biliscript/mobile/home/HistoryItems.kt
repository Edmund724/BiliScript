package com.biliscript.mobile.home

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onVisibilityChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.BiliSurfaceCard
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.cardRadius
import com.biliscript.mobile.theme.tabularMonospaceStyle

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun HistoryRecord(
    item: ShelfItem,
    bookshelf: Boolean,
    enabled: Boolean,
    libraryActions: LibraryActions?,
    onOpen: () -> Unit,
    onRequestDelete: (() -> Unit)?,
    coverBitmap: @Composable (String) -> ImageBitmap?
) {
    var expanded by remember(item.clipKey) { mutableStateOf(false) }
    val onLongPress: (() -> Unit)? = if (libraryActions == null) onRequestDelete else {
        { expanded = true }
    }
    val interactions = Modifier
        .semantics {
            if (enabled && onLongPress != null) {
                val label = if (libraryActions == null) "删除历史记录" else "更多操作"
                customActions = listOf(
                    CustomAccessibilityAction(label) {
                        onLongPress()
                        true
                    }
                )
            }
        }
        .combinedClickable(
            enabled = enabled,
            role = Role.Button,
            onClick = onOpen,
            onLongClick = onLongPress
        )
    val actions: (@Composable () -> Unit)? = if (libraryActions == null) null else {
        {
            HistoryMenu(
                item = item,
                actions = libraryActions,
                enabled = enabled,
                expanded = expanded,
                onExpand = { expanded = it }
            )
        }
    }
    val secondary = item.author
    if (bookshelf) {
        BookshelfItemCell(item, secondary, coverBitmap, interactions, actions)
    } else {
        GroupedHistoryListRow(item, secondary, coverBitmap, interactions, actions)
    }
}

@Composable
internal fun ShelfItemActions(item: ShelfItem, actions: LibraryActions, enabled: Boolean = true) {
    var expanded by remember(item.clipKey) { mutableStateOf(false) }
    HistoryMenu(item, actions, enabled, expanded) { expanded = it }
}

@Composable
private fun HistoryMenu(
    item: ShelfItem,
    actions: LibraryActions,
    enabled: Boolean,
    expanded: Boolean,
    onExpand: (Boolean) -> Unit
) {
    val colors = BiliScriptTheme.colors
    var confirming by remember(item.clipKey) { mutableStateOf(false) }
    Box {
        BiliTouchIconButton(
            onClick = { onExpand(true) },
            enabled = enabled,
            contentDescription = "更多",
            modifier = Modifier.testTag("shelf_more_${item.clipKey}"),
            tint = colors.textSecondary
        ) {
            Icon(ReaderIcons.moreVert, null, Modifier.size(20.dp))
        }
        DropdownMenu(
            expanded = expanded && enabled,
            onDismissRequest = { onExpand(false) },
            containerColor = colors.elevated
        ) {
            DropdownMenuItem(
                modifier = Modifier.testTag("shelf_favorite_${item.clipKey}"),
                text = { Text(if (item.favorite) "取消收藏" else "收藏", color = colors.textPrimary) },
                onClick = {
                    onExpand(false)
                    actions.onToggleFavorite(item.clipKey)
                }
            )
            if (item.recent) {
                DropdownMenuItem(
                    text = { Text("从最近移除", color = colors.textPrimary) },
                    onClick = {
                        onExpand(false)
                        actions.onRemoveRecent(item.clipKey)
                    }
                )
            }
            DropdownMenuItem(
                text = { Text("删除", color = colors.danger) },
                onClick = {
                    onExpand(false)
                    confirming = true
                }
            )
        }
    }
    if (confirming) {
        BiliConfirmDialog(
            title = "删除《${item.title.ifBlank { item.input }}》？",
            message = "本机保存的阅读进度、标记、转写字幕和对话将一起删除。",
            confirmLabel = "删除",
            destructive = true,
            busy = !enabled,
            confirmModifier = Modifier.testTag("shelf_delete_confirm"),
            onConfirm = {
                confirming = false
                actions.onDelete(item.clipKey)
            },
            onDismiss = { confirming = false }
        )
    }
}

@Composable
private fun BookshelfItemCell(
    item: ShelfItem,
    secondary: String,
    coverBitmap: @Composable (String) -> ImageBitmap?,
    interactions: Modifier,
    actions: (@Composable () -> Unit)?
) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .clip(RoundedCornerShape(topStart = BiliScriptRadius.lg, topEnd = BiliScriptRadius.lg))
            .then(interactions)
            .testTag("home_history_item_${item.clipKey}")
    ) {
        Box(Modifier.fillMaxWidth()) {
            VideoCoverThumbnail(
                coverBitmap = coverBitmap,
                coverUrl = item.coverUrl,
                cornerRadius = BiliScriptRadius.lg,
                fallbackCode = extractVideoDisplayCode(item),
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
            )
            if (actions != null) {
                Box(Modifier.align(Alignment.TopEnd), contentAlignment = Alignment.Center) {
                    Spacer(Modifier.size(28.dp).background(colors.card.copy(alpha = 0.9f), CircleShape))
                    actions()
                }
            }
        }
        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
        Text(
            text = item.title.ifBlank { item.input },
            style = BiliScriptTheme.typography.listTitle,
            color = colors.textPrimary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
        if (secondary.isNotBlank()) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = secondary,
                style = BiliScriptTheme.typography.listMetadata,
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (item.hasOverview || item.hasChat) {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            HistoryAssetStatusRow(item = item)
        }
    }
}

private val historyCoverWidth = 76.dp

@Composable
internal fun GroupedHistoryListCell(
    first: Boolean, last: Boolean, content: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    // 中间行只绘制卡片的直边，首尾保留圆角与阴影。被裁去的部分不计入滚动高度。
    val inset = colors.cardRadius + BiliScriptSpacing.detail
    val top = if (first) 0.dp else inset
    val bottom = if (last) 0.dp else inset
    BiliSurfaceCard(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (first) Modifier.testTag("home_history_grouped_list") else Modifier)
            .drawWithContent {
                val margin = BiliScriptSpacing.group.toPx()
                clipRect(-margin, if (first) -margin else 0f, size.width + margin,
                    if (last) size.height + margin else size.height) {
                    this@drawWithContent.drawContent()
                }
            }
            .layout { measurable, constraints ->
                val surface = measurable.measure(constraints)
                val offset = top.roundToPx()
                layout(surface.width, surface.height - offset - bottom.roundToPx()) {
                    surface.place(0, -offset)
                }
            },
        contentPadding = PaddingValues(top = top, bottom = bottom)
    ) {
        content()
        if (!last) {
            HorizontalDivider(
                modifier = Modifier.padding(
                    start = BiliScriptSpacing.group + historyCoverWidth + BiliScriptSpacing.item,
                    end = BiliScriptSpacing.group
                ),
                thickness = 0.5.dp,
                color = colors.divider
            )
        }
    }
}

@Composable
private fun GroupedHistoryListRow(
    item: ShelfItem,
    secondary: String,
    coverBitmap: @Composable (String) -> ImageBitmap?,
    interactions: Modifier,
    actions: (@Composable () -> Unit)?
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(interactions)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
            .testTag("home_history_item_${item.clipKey}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        VideoCoverThumbnail(
            coverBitmap = coverBitmap,
            coverUrl = item.coverUrl,
            cornerRadius = 10.dp,
            modifier = Modifier
                .width(historyCoverWidth)
                .aspectRatio(16f / 9f)
        )
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = item.title.ifBlank { item.input },
                style = BiliScriptTheme.typography.listTitle,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (secondary.isNotBlank()) {
                Text(
                    text = secondary,
                    style = BiliScriptTheme.typography.listMetadata,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (item.hasOverview || item.hasChat) {
                HistoryAssetStatusRow(item = item)
            }
        }
        actions?.invoke()
    }
}

@Composable
internal fun VideoCoverThumbnail(
    coverUrl: String?,
    cornerRadius: androidx.compose.ui.unit.Dp,
    coverBitmap: @Composable (String) -> ImageBitmap?,
    modifier: Modifier = Modifier,
    fallbackCode: String? = null
) {
    val colors = BiliScriptTheme.colors
    val shape = RoundedCornerShape(cornerRadius)
    var visible by remember { mutableStateOf(false) }
    val bitmap = if (visible && !coverUrl.isNullOrBlank()) coverBitmap(coverUrl) else null
    val innerStroke = if (colors.isDark) {
        Color.White.copy(alpha = 0.08f)
    } else {
        Color.Black.copy(alpha = 0.06f)
    }
    val fallbackBg = if (colors.isDark) colors.surface3 else colors.surface2

    Box(
        modifier = modifier
            .onVisibilityChanged(minFractionVisible = 0f) { visible = it }
            .clip(shape)
            .background(fallbackBg)
            .border(width = 0.5.dp, color = innerStroke, shape = shape),
        contentAlignment = Alignment.Center
    ) {
        if (bitmap != null) {
            Image(
                bitmap = bitmap,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
                modifier = Modifier.padding(horizontal = BiliScriptSpacing.related)
            ) {
                Icon(
                    imageVector = ReaderIcons.tv,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(if (fallbackCode != null) 24.dp else 18.dp)
                )
                if (fallbackCode != null) {
                    Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                    Text(
                        text = fallbackCode,
                        style = tabularMonospaceStyle(MaterialTheme.typography.labelMedium),
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

@Composable
private fun HistoryAssetStatusRow(item: ShelfItem) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (item.hasOverview) {
            BiliStatusDot(label = "概览", tone = BiliStatusTone.SUCCESS)
        }
        if (item.hasChat) {
            BiliStatusDot(label = "对话", tone = BiliStatusTone.NEUTRAL)
        }
    }
}
