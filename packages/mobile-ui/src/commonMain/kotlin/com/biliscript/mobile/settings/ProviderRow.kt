package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.ReaderIcons

@Composable
internal fun <T> ProviderGroup(
    title: String,
    items: List<T>,
    emptyHint: String,
    addLabel: String,
    onAdd: () -> Unit,
    addModifier: Modifier,
    modifier: Modifier = Modifier,
    footnote: String? = null,
    addEnabled: Boolean = true,
    addMinHeight: Dp = 32.dp,
    row: @Composable (Int, T) -> Unit
) {
    val colors = BiliScriptTheme.colors
    SettingsGroupCard(
        title = title,
        modifier = modifier,
        contentPadding = PaddingValues(0.dp),
        trailing = {
            BiliSecondaryButton(
                text = addLabel,
                minHeight = addMinHeight,
                enabled = addEnabled,
                onClick = onAdd,
                leadingIcon = {
                    Icon(
                        imageVector = ReaderIcons.add,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = addModifier
            )
        }
    ) {
        if (items.isEmpty()) {
            Text(
                text = emptyHint,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
                modifier = Modifier.padding(BiliScriptSpacing.group)
            )
        } else {
            items.forEachIndexed { index, item ->
                if (index > 0) {
                    SettingsRowDivider(startIndent = BiliScriptSpacing.group + ProviderLogoSize + BiliScriptSpacing.item)
                }
                row(index, item)
            }
        }
        if (!footnote.isNullOrBlank()) {
            if (items.isNotEmpty()) {
                SettingsRowDivider(startIndent = BiliScriptSpacing.group)
            }
            Text(
                text = footnote,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
            )
        }
    }
}

@Composable
internal fun ProviderRow(
    name: String,
    host: String,
    presetId: String,
    modifier: Modifier = Modifier,
    nameModifier: Modifier = Modifier,
    summary: String = "",
    missingKey: Boolean = false,
    badge: (@Composable () -> Unit)? = null,
    actions: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = if (summary.isEmpty()) 72.dp else 88.dp)
            .padding(
                start = BiliScriptSpacing.group,
                end = BiliScriptSpacing.detail,
                top = BiliScriptSpacing.item,
                bottom = BiliScriptSpacing.item
            ),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ProviderLogo(presetId)
        Column(
            modifier = Modifier.weight(1f).padding(horizontal = BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = name,
                modifier = nameModifier,
                style = BiliScriptTheme.typography.emphasizedBody,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            badge?.invoke()
            if (host.isNotBlank()) {
                Text(
                    text = host,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (summary.isNotEmpty()) {
                Text(
                    text = summary,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (missingKey) colors.warn else colors.textSecondary
                )
            }
        }
        actions()
    }
}
