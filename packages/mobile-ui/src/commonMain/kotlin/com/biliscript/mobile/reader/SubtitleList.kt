package com.biliscript.mobile.reader

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliInputField
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliTouchIconButton
import com.biliscript.mobile.theme.BiliType
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.readingBody
import com.biliscript.mobile.theme.tabularNumberStyle

@Composable
internal fun SubtitleSearchCounter(search: SubtitleSearch) {
    if (search.query.isEmpty()) return
    val colors = BiliScriptTheme.colors
    Text(
        text = search.counter,
        style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
        color = if (search.matches.isEmpty()) colors.textFaint else colors.tintedAccentText,
        maxLines = 1,
        softWrap = false,
        modifier = Modifier.testTag("subtitle_search_match_count")
    )
}

@Composable
internal fun SubtitleSearchBar(
    search: SubtitleSearch,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    placeholder: String,
    inputModifier: Modifier = Modifier,
    onFocus: () -> Unit = {},
    showNavigation: Boolean = true,
    actions: @Composable () -> Unit
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().testTag("subtitle_controls_strip"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        BiliInputField(
            value = searchQuery,
            onValueChange = onSearchQueryChange,
            placeholder = placeholder,
            containerColor = if (colors.canvas == colors.card) colors.surface2 else colors.card,
            inputTestTag = "reader_subtitle_search",
            modifier = Modifier.weight(1f).then(inputModifier),
            minHeight = BiliScriptTouchMin,
            onFocusChanged = { focused ->
                if (focused) onFocus()
            },
            leading = {
                Icon(
                    imageVector = ReaderIcons.search,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(18.dp)
                )
            },
            trailing = if (searchQuery.isNotEmpty()) {
                {
                    BiliTouchIconButton(
                        onClick = { onSearchQueryChange("") },
                        contentDescription = "清空字幕搜索",
                        tint = colors.textSecondary
                    ) {
                        Icon(
                            imageVector = ReaderIcons.close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            } else {
                null
            }
        )
        if (search.query.isEmpty()) {
            actions()
        } else if (showNavigation) {
            BiliTouchIconButton(
                onClick = { search.move(-1) },
                contentDescription = "上一条匹配字幕",
                enabled = search.matches.isNotEmpty(),
                tint = colors.textPrimary,
                modifier = Modifier.testTag("subtitle_search_prev")
            ) {
                Icon(ReaderIcons.keyboardArrowUp, null, Modifier.size(22.dp))
            }
            BiliTouchIconButton(
                onClick = { search.move(1) },
                contentDescription = "下一条匹配字幕",
                enabled = search.matches.isNotEmpty(),
                tint = colors.textPrimary,
                modifier = Modifier.testTag("subtitle_search_next")
            ) {
                Icon(ReaderIcons.keyboardArrowDown, null, Modifier.size(22.dp))
            }
        }
    }
}

@Composable
internal fun SubtitleSearchEmpty(search: SubtitleSearch, hasCues: Boolean) {
    if (search.query.isNotEmpty() && search.matches.isEmpty() && hasCues) {
        Text(
            text = "未找到包含“${search.query}”的字幕片段。",
            style = MaterialTheme.typography.bodySmall,
            color = BiliScriptTheme.colors.textSecondary,
            modifier = Modifier.testTag("subtitle_search_no_match")
        )
    }
}

@Composable
internal fun subtitlePadding(bottom: Dp = BiliScriptSpacing.group) = PaddingValues(
    start = BiliScriptTheme.pageGutter - BiliScriptSpacing.related,
    end = BiliScriptTheme.pageGutter - BiliScriptSpacing.related,
    top = BiliScriptSpacing.detail,
    bottom = bottom
)

internal fun LazyListScope.subtitleItems(
    cues: List<ReaderCue>,
    search: SubtitleSearch,
    selectedIndices: Set<Int>,
    highlighted: Set<Int> = emptySet(),
    isStreamingPreview: Boolean = false,
    onJump: (Int) -> Unit,
    onSelect: (Int) -> Unit,
    onLongPress: ((Int) -> Unit)? = null
) {
    itemsIndexed(
        items = cues,
        key = { index, cue ->
            if (isStreamingPreview) "preview_${index}_${cue.from}" else "${index}_${cue.from}"
        }
    ) { index, cue ->
        SubtitleCueRow(
            index = index,
            cue = cue,
            isStreamingPreview = isStreamingPreview,
            isHighlighted = index in highlighted,
            isSelected = !isStreamingPreview && index in selectedIndices,
            isActiveSearchMatch = search.activeIndex == index,
            trimmedQuery = search.query,
            onJump = { onJump(index) },
            onSelect = { onSelect(index) },
            onLongPress = onLongPress?.let { action -> { action(index) } }
        )
    }
}

private val subtitleHighlightWidth = 3.dp
private val subtitleRowShape = RoundedCornerShape(14.dp)

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SubtitleCueRow(
    index: Int,
    cue: ReaderCue,
    isStreamingPreview: Boolean,
    isHighlighted: Boolean,
    isSelected: Boolean,
    isActiveSearchMatch: Boolean,
    trimmedQuery: String,
    onJump: () -> Unit,
    onSelect: () -> Unit,
    onLongPress: (() -> Unit)?
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val rowBg = when {
        isSelected -> colors.accentSoft
        isActiveSearchMatch -> colors.surface2
        else -> Color.Transparent
    }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(subtitleRowShape)
            .background(rowBg)
            .testTag(if (isStreamingPreview) "subtitle_asr_preview_cue_$index" else "reader_subtitle_cue_$index")
    ) {
        if (isHighlighted) {
            Spacer(
                modifier = Modifier
                    .matchParentSize()
                    .wrapContentWidth(Alignment.Start)
                    .width(subtitleHighlightWidth)
                    .drawBehind { drawRect(colors.accent) }
                    .testTag("subtitle_cue_highlight_bar_$index")
            )
        }
        Row(modifier = Modifier.fillMaxWidth().padding(start = if (isHighlighted) subtitleHighlightWidth else 0.dp)) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .alignByBaseline()
                    .sizeIn(minWidth = 56.dp, minHeight = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .clickable(role = Role.Button) {
                        haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        onJump()
                    }
                    .padding(BiliScriptSpacing.related)
                    .semantics {
                        contentDescription = "跳转到 ${formatTimestampSeconds(cue.from)}"
                    }
                    .testTag("subtitle_cue_timestamp_$index")
            ) {
                Text(
                    text = formatTimestampSeconds(cue.from),
                    style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                    color = colors.timeAccent,
                    maxLines = 1
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .alignByBaseline()
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .combinedClickable(
                        enabled = !isStreamingPreview,
                        onClick = onSelect,
                        onLongClick = onLongPress
                    )
                    .padding(
                        start = BiliScriptSpacing.detail,
                        end = BiliScriptSpacing.item,
                        top = BiliScriptSpacing.related,
                        bottom = BiliScriptSpacing.related
                    )
                    .semantics {
                        this.selected = isSelected
                    }
                    .testTag("subtitle_cue_body_$index")
            ) {
                Text(
                    text = highlightQueryMatches(
                        text = cue.content,
                        query = trimmedQuery,
                        highlightBg = colors.accentSoft,
                        highlightFg = colors.accent
                    ).readingBody(),
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (isStreamingPreview) colors.textSecondary else colors.textPrimary
                )
            }
        }
    }
}

@Composable
internal fun highlightQueryMatches(
    text: String,
    query: String,
    highlightBg: Color,
    highlightFg: Color
): AnnotatedString = remember(text, query, highlightBg, highlightFg) {
    if (query.isEmpty() || text.isEmpty()) return@remember AnnotatedString(text)
    buildAnnotatedString {
        append(text)
        var start = 0
        while (start < text.length) {
            val match = text.indexOf(query, startIndex = start, ignoreCase = true)
            if (match < 0) break
            val end = match + query.length
            addStyle(
                style = SpanStyle(
                    background = highlightBg,
                    color = highlightFg,
                    fontWeight = BiliType.strong
                ),
                start = match,
                end = end
            )
            start = end
        }
    }
}
