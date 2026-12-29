package com.biliscript.mobile.theme

import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemColors
import androidx.compose.material3.ListItemShapes
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip

// CPF 的 SegmentedListItem 需要操作回调，只读项使用同组的静态轮廓。
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun MaterialReadOnlyListItem(
    shapes: ListItemShapes,
    colors: ListItemColors,
    leadingContent: @Composable () -> Unit,
    trailingContent: @Composable () -> Unit,
    content: @Composable () -> Unit
) {
    ListItem(
        headlineContent = content,
        modifier = Modifier.clip(shapes.shape),
        colors = colors,
        leadingContent = leadingContent,
        trailingContent = trailingContent
    )
}
