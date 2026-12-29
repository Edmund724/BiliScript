package com.biliscript.mobile.home

import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSegmentOption
import com.biliscript.mobile.theme.BiliSegmentedControl
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliSurfaceBorder
import com.biliscript.mobile.theme.biliSurfaceShadow
import com.biliscript.mobile.theme.inputRadius
import com.biliscript.mobile.theme.rememberBoundTextFieldState

@Composable
internal fun HomeHistorySectionBar(
    searchExpanded: Boolean,
    onOpenSearch: () -> Unit,
    requestSearchFocus: Boolean,
    onFocusRequested: () -> Unit,
    onCloseSearch: () -> Unit,
    isBookshelfView: Boolean,
    onToggleBookshelfView: () -> Unit,
    keyword: String,
    onKeywordChange: (String) -> Unit,
    group: ShelfGroup,
    availableGroups: List<ShelfGroup>,
    onGroupChange: ((ShelfGroup) -> Unit)?,
    enabled: Boolean,
    searchTag: String,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    val focusRequester = remember { FocusRequester() }
    val searchLabel = if (availableGroups.isEmpty()) "搜索最近伴读" else "搜索书架"
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterEnd
        ) {
            androidx.compose.animation.AnimatedVisibility(
                visible = !searchExpanded,
                enter = fadeIn(tween(120)),
                exit = fadeOut(tween(100))
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (availableGroups.size > 1 && onGroupChange != null) {
                        BiliSegmentedControl(
                            options = availableGroups.map {
                                BiliSegmentOption(it, it.label, "shelf_group_${it.name.lowercase()}")
                            },
                            selected = group,
                            onSelect = onGroupChange,
                            enabled = enabled,
                            modifier = Modifier.weight(1f),
                            compact = true
                        )
                    } else {
                        val heading = when (group) {
                            ShelfGroup.RECENT -> "最近伴读"
                            ShelfGroup.FAVORITES -> "收藏"
                        }
                        Text(
                            text = heading,
                            modifier = Modifier.weight(1f).padding(start = BiliScriptSpacing.detail),
                            style = BiliScriptTheme.typography.sectionLabel,
                            color = colors.textFaint,
                            maxLines = 1
                        )
                    }
                    BiliTouchIconButton(
                        onClick = onOpenSearch,
                        contentDescription = searchLabel,
                        enabled = enabled,
                        tint = colors.textSecondary,
                        modifier = Modifier.testTag("home_history_search_toggle")
                    ) {
                        Icon(ReaderIcons.search, contentDescription = null, modifier = Modifier.size(20.dp))
                    }
                }
            }
            androidx.compose.animation.AnimatedVisibility(
                visible = searchExpanded,
                enter = expandHorizontally(tween(200), expandFrom = Alignment.End) + fadeIn(tween(120)),
                exit = shrinkHorizontally(tween(160), shrinkTowards = Alignment.End) + fadeOut(tween(120))
            ) {
                HistorySearchField(keyword, onKeywordChange, onCloseSearch, focusRequester, searchTag, searchLabel, enabled)
                LaunchedEffect(searchExpanded, requestSearchFocus) {
                    if (searchExpanded && requestSearchFocus) {
                        focusRequester.requestFocus()
                        onFocusRequested()
                    }
                }
            }
        }
        BiliTouchIconButton(
            onClick = onToggleBookshelfView,
            enabled = enabled,
            contentDescription = if (isBookshelfView) "切换为列表视图" else "切换为封面书架视图",
            tint = colors.textSecondary,
            modifier = Modifier.testTag("home_view_mode_toggle")
        ) {
            Icon(
                imageVector = if (isBookshelfView) ReaderIcons.formatListBulleted else ReaderIcons.gridView,
                contentDescription = null,
                modifier = Modifier.size(20.dp)
            )
        }
    }
}

@Composable
private fun HistorySearchField(
    keyword: String,
    onKeywordChange: (String) -> Unit,
    onCloseSearch: () -> Unit,
    focusRequester: FocusRequester,
    searchTag: String,
    searchLabel: String,
    enabled: Boolean
) {
    val colors = BiliScriptTheme.colors
    val keyboard = LocalSoftwareKeyboardController.current
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val shape = RoundedCornerShape(colors.inputRadius)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(BiliScriptTouchMin)
            .biliSurfaceShadow(cornerRadius = colors.inputRadius, subtle = true)
            .clip(shape)
            .background(colors.card)
            .border(biliSurfaceBorder(colors, focused), shape),
        verticalAlignment = Alignment.CenterVertically
    ) {
        BiliTouchIconButton(
            onClick = onCloseSearch,
            contentDescription = "退出搜索",
            tint = colors.textSecondary
        ) {
            Icon(ReaderIcons.arrowBack, contentDescription = null, modifier = Modifier.size(20.dp))
        }
        BasicTextField(
            state = rememberBoundTextFieldState(keyword, onKeywordChange),
            modifier = Modifier
                .weight(1f)
                .focusRequester(focusRequester)
                .testTag(searchTag),
            enabled = enabled,
            interactionSource = interactionSource,
            lineLimits = TextFieldLineLimits.SingleLine,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.textPrimary),
            cursorBrush = SolidColor(colors.accent),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            onKeyboardAction = { keyboard?.hide() },
            decorator = { innerTextField ->
                Box(
                    modifier = Modifier.fillMaxHeight(),
                    contentAlignment = Alignment.CenterStart
                ) {
                    if (keyword.isEmpty()) {
                        Text(
                            text = searchLabel,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textFaint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    innerTextField()
                }
            }
        )
        if (keyword.isNotEmpty()) {
            BiliTouchIconButton(
                onClick = { onKeywordChange("") },
                enabled = enabled,
                contentDescription = "清空筛选",
                tint = colors.textSecondary,
                modifier = Modifier.testTag("home_history_filter_clear")
            ) {
                Icon(ReaderIcons.close, contentDescription = null, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
internal fun HomeEmptyState(hasKeyword: Boolean, group: ShelfGroup, recentEmptyText: String) {
    val colors = BiliScriptTheme.colors
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(
                top = if (hasKeyword) BiliScriptSpacing.section else BiliScriptSpacing.section * 2,
                bottom = BiliScriptSpacing.section,
                start = BiliScriptSpacing.group,
                end = BiliScriptSpacing.group
            )
            .testTag(if (hasKeyword) "home_history_empty_filtered" else "home_history_empty"),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = when {
                hasKeyword -> "无匹配伴读记录"
                group == ShelfGroup.FAVORITES -> "暂无收藏"
                else -> recentEmptyText
            },
            style = BiliScriptTheme.typography.supportingText,
            color = if (hasKeyword) colors.textSecondary else colors.textFaint,
            textAlign = TextAlign.Center
        )
    }
}
