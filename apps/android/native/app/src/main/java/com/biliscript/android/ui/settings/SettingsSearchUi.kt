package com.biliscript.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.theme.BiliInputField
import com.biliscript.android.ui.theme.BiliLazyColumn
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliTouchIconButton

internal val SettingsSearchLabel = "搜索设置"

@Composable
internal fun SettingsSearchButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    active: Boolean = false
) {
    BiliTouchIconButton(
        onClick = onClick,
        contentDescription = SettingsSearchLabel,
        modifier = modifier.testTag("settings_search_button"),
        active = active
    ) {
        Icon(
            imageVector = Icons.Outlined.Search,
            contentDescription = null
        )
    }
}

@Composable
internal fun SettingsSearchCloseButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    BiliTouchIconButton(
        onClick = onClick,
        contentDescription = "取消搜索",
        modifier = modifier.testTag("settings_search_close_button")
    ) {
        Icon(
            imageVector = Icons.Outlined.Close,
            contentDescription = null
        )
    }
}

@Composable
internal fun SettingsSearchView(
    query: String,
    onQueryChange: (String) -> Unit,
    hits: List<SettingsSearchHit>,
    topPadding: Dp,
    onSelect: (SettingsSearchHit) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val focusRequester = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    var selectedIndex by remember(query) { mutableIntStateOf(0) }
    val safeSelectedIndex = if (hits.isEmpty()) 0 else selectedIndex.coerceIn(0, hits.lastIndex)

    LaunchedEffect(Unit) {
        withFrameNanos { }
        runCatching { focusRequester.requestFocus() }
    }

    fun openSelected() {
        val hit = hits.getOrNull(safeSelectedIndex) ?: return
        keyboardController?.hide()
        focusManager.clearFocus()
        onSelect(hit)
    }

    Column(
        modifier = modifier
            .fillMaxHeight()
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(
                start = BiliScriptTheme.pageGutter,
                end = BiliScriptTheme.pageGutter,
                top = topPadding,
                bottom = BiliScriptSpacing.group
            )
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (event.key) {
                    Key.DirectionDown -> {
                        if (hits.isNotEmpty()) {
                            selectedIndex = (safeSelectedIndex + 1).coerceAtMost(hits.lastIndex)
                        }
                        true
                    }
                    Key.DirectionUp -> {
                        if (hits.isNotEmpty()) {
                            selectedIndex = (safeSelectedIndex - 1).coerceAtLeast(0)
                        }
                        true
                    }
                    Key.Enter -> {
                        if (hits.isEmpty()) false else {
                            openSelected()
                            true
                        }
                    }
                    Key.Escape -> {
                        onClose()
                        true
                    }
                    else -> false
                }
            }
            .testTag("settings_search_view"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
    ) {
        BiliInputField(
            value = query,
            onValueChange = onQueryChange,
            placeholder = SettingsSearchLabel,
            modifier = Modifier.fillMaxWidth(),
            inputTestTag = "settings_search_input",
            focusRequester = focusRequester,
            leading = {
                Icon(
                    imageVector = Icons.Outlined.Search,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(18.dp)
                )
            },
            trailing = if (query.isNotEmpty()) {
                {
                    BiliTouchIconButton(
                        onClick = {
                            onQueryChange("")
                            runCatching { focusRequester.requestFocus() }
                        },
                        contentDescription = "清除搜索内容",
                        modifier = Modifier.testTag("settings_search_clear")
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            } else {
                null
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { openSelected() })
        )

        if (query.isNotBlank()) {
            if (hits.isEmpty()) {
                Text(
                    text = "没有找到与“${query.trim()}”相关的设置。试试缩短关键词。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = BiliScriptSpacing.item)
                        .testTag("settings_search_empty")
                )
            } else {
                BiliLazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentPadding = PaddingValues(bottom = BiliScriptSpacing.group),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                ) {
                    items(hits.size, key = { hits[it].entry.item.id }) { index ->
                        val hit = hits[index]
                        SettingsSearchResultRow(
                            hit = hit,
                            query = query,
                            selected = index == safeSelectedIndex,
                            onClick = { onSelect(hit) }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsSearchResultRow(
    hit: SettingsSearchHit,
    query: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val entry = hit.entry
    val shape = RoundedCornerShape(BiliScriptRadius.md)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(shape)
            .background(if (selected) colors.accentSoft else colors.surface2.copy(alpha = 0.35f))
            .selectable(
                selected = selected,
                role = Role.Button,
                onClick = onClick
            )
            .testTag("settings_search_result_${entry.item.id}")
            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            HighlightedSearchText(
                text = entry.title,
                query = query,
                style = BiliScriptTheme.typography.emphasizedBody,
                color = colors.textPrimary
            )
            HighlightedSearchText(
                text = entry.path.joinToString(" › "),
                query = query,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                maxLines = 1
            )
        }
        Icon(
            imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
            contentDescription = null,
            tint = if (selected) colors.accent else colors.textFaint,
            modifier = Modifier.size(18.dp)
        )
    }
}

@Composable
internal fun HighlightedSearchText(
    text: String,
    query: String,
    style: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    maxLines: Int = 2
) {
    val colors = BiliScriptTheme.colors
    val annotated = remember(text, query, colors.accent, colors.accentSoft) {
        highlightAnnotatedSearchText(text, query, colors.accent, colors.accentSoft)
    }
    Text(
        text = annotated,
        style = style,
        color = color,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
    )
}

internal fun highlightAnnotatedSearchText(
    text: String,
    query: String,
    highlightColor: Color,
    highlightBackground: Color
): AnnotatedString = buildAnnotatedString {
    highlightSettingsSearchText(text, query).forEach { segment ->
        if (segment.highlighted) {
            withStyle(SpanStyle(color = highlightColor, background = highlightBackground)) {
                append(segment.text)
            }
        } else {
            append(segment.text)
        }
    }
}
