package com.biliscript.mobile.theme

import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItemColors
import androidx.compose.material3.ListItemShapes
import androidx.compose.material3.SegmentedListItem
import androidx.compose.runtime.Composable

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun MaterialReadOnlyListItem(
    shapes: ListItemShapes,
    colors: ListItemColors,
    leadingContent: @Composable () -> Unit,
    trailingContent: @Composable () -> Unit,
    content: @Composable () -> Unit
) {
    SegmentedListItem(
        shapes = shapes,
        colors = colors,
        leadingContent = leadingContent,
        trailingContent = trailingContent,
        content = content
    )
}
