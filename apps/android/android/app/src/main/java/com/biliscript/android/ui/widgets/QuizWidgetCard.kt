package com.biliscript.android.ui.widgets

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.richmedia.parseInlineMathToAnnotatedString
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.biliSurfaceBorder
import com.biliscript.android.ui.theme.biliSurfaceShadow
import com.biliscript.android.ui.theme.cardRadius
import com.biliscript.android.ui.theme.tabularNumberStyle

internal const val TAG_WIDGET_QUIZ_CARD = "widget_quiz_card"
internal const val TAG_WIDGET_QUIZ_SCORE = "widget_quiz_score"
internal const val TAG_WIDGET_QUIZ_RESET = "widget_quiz_reset"
internal const val TAG_WIDGET_QUIZ_SUBMIT_PREFIX = "widget_quiz_submit_"
internal const val TAG_WIDGET_QUIZ_EXPLAIN_TOGGLE_PREFIX = "widget_quiz_explain_toggle_"
internal const val TAG_WIDGET_QUIZ_EXPLANATION_PREFIX = "widget_quiz_explanation_"

internal fun quizOptionTag(questionIndex: Int, optionIndex: Int): String =
    "widget_quiz_q${questionIndex}_opt$optionIndex"

@Composable
internal fun QuizWidgetCard(
    rawSource: String,
    closed: Boolean,
    modifier: Modifier = Modifier,
    onJumpToTime: (Double) -> Unit = {}
) {
    val result = remember(rawSource, closed) {
        parseNativeWidgetBlock(NativeWidgetKind.QUIZ, rawSource, closed)
    }
    when (result) {
        is NativeWidgetParseResult.Streaming -> {
            NativeWidgetStreamingSkeleton(
                kind = NativeWidgetKind.QUIZ,
                rawText = result.rawText,
                modifier = modifier
            )
        }
        is NativeWidgetParseResult.Invalid -> {
            NativeWidgetFallbackCard(
                kind = NativeWidgetKind.QUIZ,
                lines = result.fallbackLines,
                rawText = result.rawText,
                modifier = modifier
            )
        }
        is NativeWidgetParseResult.Ready -> {
            val payload = result.payload as? NativeWidgetPayload.Quiz
            if (payload != null) {
                QuizWidgetCard(
                    data = payload.data,
                    modifier = modifier,
                    onJumpToTime = onJumpToTime
                )
            }
        }
    }
}

@Composable
internal fun QuizWidgetCard(
    data: NativeQuizData,
    modifier: Modifier = Modifier,
    onJumpToTime: (Double) -> Unit = {}
) {
    val colors = BiliScriptTheme.colors
    val haptic = LocalHapticFeedback.current
    val selections = remember(data) { mutableStateMapOf<String, Set<Int>>() }
    val submitted = remember(data) { mutableStateMapOf<String, Boolean>() }
    val explanationExpanded = remember(data) { mutableStateMapOf<String, Boolean>() }

    val submittedCount = data.questions.count { submitted[it.id] == true }
    val correctCount = data.questions.count { q ->
        submitted[q.id] == true && (selections[q.id] ?: emptySet()) == q.answer.toSet()
    }
    val hasAnyActivity = submittedCount > 0 || selections.values.any { it.isNotEmpty() }
    val primaryUnsubmittedId = data.questions.firstOrNull { submitted[it.id] != true }?.id

    val cardRadius = colors.cardRadius
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .biliSurfaceShadow(cornerRadius = cardRadius)
            .testTag(TAG_WIDGET_QUIZ_CARD),
        shape = RoundedCornerShape(cardRadius),
        color = colors.card,
        contentColor = colors.textPrimary,
        border = biliSurfaceBorder(colors = colors),
        tonalElevation = 0.dp,
        shadowElevation = 0.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = data.title?.takeIf { it.isNotBlank() } ?: NativeWidgetKind.QUIZ.displayLabel(),
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    val scoreText = if (submittedCount > 0) {
                        "得分 $correctCount / ${data.questions.size} · 已提交 $submittedCount 题"
                    } else {
                        "${data.questions.size} 道题"
                    }
                    Text(
                        text = scoreText,
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textSecondary,
                        maxLines = 1,
                        modifier = Modifier.testTag(TAG_WIDGET_QUIZ_SCORE)
                    )
                }
                if (hasAnyActivity) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .clickable(
                                role = Role.Button,
                                onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    selections.clear()
                                    submitted.clear()
                                    explanationExpanded.clear()
                                }
                            )
                            .padding(horizontal = BiliScriptSpacing.related)
                            .testTag(TAG_WIDGET_QUIZ_RESET)
                    ) {
                        Text(
                            text = "重置",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.textSecondary
                        )
                    }
                }
            }

            data.questions.forEachIndexed { qIndex, question ->
                HorizontalDivider(thickness = 1.dp, color = colors.border)
                val selectedSet = selections[question.id] ?: emptySet()
                val isSubmitted = submitted[question.id] == true
                val answerSet = remember(question.answer) { question.answer.toSet() }
                val isCorrect = isSubmitted && selectedSet == answerSet
                val isMulti = question.type == "multi"
                val isExpanded = explanationExpanded[question.id] ?: true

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
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "第 ${qIndex + 1} 题",
                                style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                                color = colors.textSecondary
                            )
                            Text(
                                text = if (isMulti) "多选" else "单选",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textFaint
                            )
                        }
                        val ts = question.timestamp
                        if (ts != null) {
                            WidgetTimestampPill(
                                seconds = ts,
                                onJumpToTime = onJumpToTime
                            )
                        }
                    }

                    val questionAnnotated = remember(question.question, colors.textPrimary, colors.accent) {
                        parseInlineMathToAnnotatedString(question.question, colors.textPrimary, colors.accent)
                    }
                    Text(
                        text = questionAnnotated,
                        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                        color = colors.textPrimary
                    )

                    Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)) {
                        question.options.forEachIndexed { optIndex, optionText ->
                            val isSelected = optIndex in selectedSet
                            val isAnswer = optIndex in answerSet
                            val optionLetter = ('A' + optIndex).toString()

                            val bgColor: Color
                            val borderColor: Color
                            val badgeColor: Color
                            val textColor: Color
                            when {
                                !isSubmitted && isSelected -> {
                                    bgColor = colors.accentSoft
                                    borderColor = colors.accent.copy(alpha = 0.55f)
                                    badgeColor = colors.accent
                                    textColor = colors.textPrimary
                                }
                                !isSubmitted -> {
                                    bgColor = colors.surface2
                                    borderColor = colors.border
                                    badgeColor = colors.textSecondary
                                    textColor = colors.textPrimary
                                }
                                isAnswer -> {
                                    bgColor = colors.success.copy(alpha = 0.14f)
                                    borderColor = colors.success.copy(alpha = 0.6f)
                                    badgeColor = colors.success
                                    textColor = colors.textPrimary
                                }
                                isSelected -> {
                                    bgColor = colors.dangerSoft
                                    borderColor = colors.danger.copy(alpha = 0.6f)
                                    badgeColor = colors.danger
                                    textColor = colors.textPrimary
                                }
                                else -> {
                                    bgColor = colors.surface2
                                    borderColor = Color.Transparent
                                    badgeColor = colors.textFaint
                                    textColor = colors.textSecondary
                                }
                            }

                            val optionAnnotated = remember(optionText, textColor, colors.accent) {
                                parseInlineMathToAnnotatedString(optionText, textColor, colors.accent)
                            }
                            val optionShape = RoundedCornerShape(BiliScriptRadius.sm)

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = BiliScriptTouchMin)
                                    .clip(optionShape)
                                    .background(bgColor, optionShape)
                                    .border(1.dp, borderColor, optionShape)
                                    .semantics { selected = isSelected }
                                    .clickable(
                                        enabled = !isSubmitted,
                                        role = if (isMulti) Role.Checkbox else Role.RadioButton,
                                        onClick = {
                                            haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                            selections[question.id] = if (isMulti) {
                                                if (isSelected) selectedSet - optIndex else selectedSet + optIndex
                                            } else {
                                                setOf(optIndex)
                                            }
                                        }
                                    )
                                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                                    .testTag(quizOptionTag(qIndex, optIndex)),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                            ) {
                                Text(
                                    text = optionLetter,
                                    style = tabularNumberStyle(MaterialTheme.typography.labelLarge).copy(
                                        fontWeight = FontWeight.SemiBold
                                    ),
                                    color = badgeColor
                                )
                                Text(
                                    text = optionAnnotated,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = textColor,
                                    modifier = Modifier.weight(1f)
                                )
                                if (isSubmitted && isAnswer) {
                                    Icon(
                                        imageVector = Icons.Outlined.Check,
                                        contentDescription = "正确答案",
                                        tint = colors.success,
                                        modifier = Modifier.size(18.dp)
                                    )
                                } else if (isSubmitted && isSelected) {
                                    Icon(
                                        imageVector = Icons.Outlined.Close,
                                        contentDescription = "错误选项",
                                        tint = colors.danger,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (!isSubmitted) {
                            val submitAction = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                submitted[question.id] = true
                                explanationExpanded[question.id] = true
                            }
                            if (question.id == primaryUnsubmittedId) {
                                BiliPrimaryButton(
                                    text = "检查答案",
                                    onClick = submitAction,
                                    enabled = selectedSet.isNotEmpty(),
                                    modifier = Modifier.testTag("$TAG_WIDGET_QUIZ_SUBMIT_PREFIX$qIndex")
                                )
                            } else {
                                BiliSecondaryButton(
                                    text = "检查答案",
                                    onClick = submitAction,
                                    enabled = selectedSet.isNotEmpty(),
                                    modifier = Modifier.testTag("$TAG_WIDGET_QUIZ_SUBMIT_PREFIX$qIndex")
                                )
                            }
                        } else {
                            BiliStatusDot(
                                label = if (isCorrect) "回答正确" else "回答有误",
                                tone = if (isCorrect) BiliStatusTone.SUCCESS else BiliStatusTone.DANGER
                            )
                            if (question.explanation.isNotBlank()) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier
                                        .heightIn(min = BiliScriptTouchMin)
                                        .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                        .clickable(
                                            role = Role.Button,
                                            onClick = {
                                                explanationExpanded[question.id] = !isExpanded
                                            }
                                        )
                                        .padding(horizontal = BiliScriptSpacing.related)
                                        .testTag("$TAG_WIDGET_QUIZ_EXPLAIN_TOGGLE_PREFIX$qIndex")
                                ) {
                                    Text(
                                        text = if (isExpanded) "收起解析" else "查看解析",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.textSecondary
                                    )
                                    Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                                    Icon(
                                        imageVector = if (isExpanded) {
                                            Icons.Outlined.ExpandLess
                                        } else {
                                            Icons.Outlined.ExpandMore
                                        },
                                        contentDescription = null,
                                        tint = colors.textSecondary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                    }

                    if (isSubmitted && isExpanded && question.explanation.isNotBlank()) {
                        val barColor = if (isCorrect) colors.success else colors.danger
                        val explanationAnnotated = remember(
                            question.explanation,
                            colors.textSecondary,
                            colors.accent
                        ) {
                            parseInlineMathToAnnotatedString(
                                text = question.explanation,
                                baseColor = colors.textSecondary,
                                accentColor = colors.accent
                            )
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                .background(colors.surface2)
                                .drawBehind {
                                    drawRect(
                                        color = barColor,
                                        topLeft = Offset.Zero,
                                        size = Size(3.dp.toPx(), size.height)
                                    )
                                }
                                .padding(
                                    start = BiliScriptSpacing.item,
                                    end = BiliScriptSpacing.item,
                                    top = BiliScriptSpacing.related,
                                    bottom = BiliScriptSpacing.related
                                )
                                .testTag("$TAG_WIDGET_QUIZ_EXPLANATION_PREFIX$qIndex")
                        ) {
                            Text(
                                text = explanationAnnotated,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            }
        }
    }
}
