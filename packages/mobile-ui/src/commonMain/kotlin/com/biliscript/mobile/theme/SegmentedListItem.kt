package com.biliscript.mobile.theme

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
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
