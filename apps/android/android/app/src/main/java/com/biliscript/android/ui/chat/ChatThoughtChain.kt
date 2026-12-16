package com.biliscript.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircleOutline
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.biliscript.android.model.ChatSearchSourceItem
import com.biliscript.android.model.ChatToolStep
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.tabularNumberStyle

@Composable
internal fun ChatThoughtChain(
    thinking: String,
    toolSteps: List<ChatToolStep>,
    isStreaming: Boolean,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val cleanThinking = thinking.trim()
    if (cleanThinking.isEmpty() && toolSteps.isEmpty()) return

    val colors = BiliScriptTheme.colors
    var expanded by remember(isStreaming) { mutableStateOf(isStreaming) }
    var sourcesExpanded by remember { mutableStateOf(false) }

    val allSources = remember(toolSteps) {
        toolSteps.flatMap { it.sources }.distinctBy { it.url.ifBlank { it.title } }
    }
    val activeStep = toolSteps.lastOrNull { it.status == "searching" }
    val summaryLabel = remember(isStreaming, activeStep, cleanThinking, toolSteps.size, allSources.size) {
        when {
            isStreaming && activeStep != null -> {
                val query = activeStep.query?.takeIf { it.isNotBlank() }
                if (query != null) "${activeStep.displayName}：$query" else "正在${activeStep.displayName}..."
            }
            isStreaming -> "正在思考..."
            else -> buildList {
                if (cleanThinking.isNotEmpty()) add("思考过程")
                if (toolSteps.isNotEmpty()) add("${toolSteps.size} 次检索")
                if (allSources.isNotEmpty()) add("${allSources.size} 条来源")
            }.joinToString(" · ").ifBlank { "思考过程" }
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("chat_thought_chain")
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = BiliScriptTouchMin)
                .clip(RoundedCornerShape(BiliScriptRadius.sm))
                .clickable(
                    role = Role.Button,
                    onClickLabel = if (expanded) "收起思考过程" else "展开思考过程"
                ) { expanded = !expanded }
                .padding(vertical = BiliScriptSpacing.detail)
                .testTag("chat_thought_chain_toggle"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            Icon(
                imageVector = Icons.Outlined.AutoAwesome,
                contentDescription = null,
                tint = if (isStreaming) colors.accent else colors.textFaint,
                modifier = Modifier.size(15.dp)
            )
            Text(
                text = summaryLabel,
                style = MaterialTheme.typography.bodySmall.copy(
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium
                ),
                color = if (isStreaming) colors.accent else colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Icon(
                imageVector = if (expanded) {
                    Icons.Outlined.ExpandMore
                } else {
                    Icons.AutoMirrored.Outlined.KeyboardArrowRight
                },
                contentDescription = if (expanded) "收起" else "展开",
                tint = colors.textFaint,
                modifier = Modifier.size(18.dp)
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                if (toolSteps.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = BiliScriptSpacing.detail),
                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                    ) {
                        toolSteps.forEach { step ->
                            ToolStepRow(step = step)
                        }
                    }
                }

                if (cleanThinking.isNotEmpty()) {
                    val hairlineColor = colors.border
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .drawBehind {
                                drawRect(
                                    color = hairlineColor,
                                    topLeft = Offset.Zero,
                                    size = Size(2.dp.toPx(), size.height)
                                )
                            }
                            .padding(start = BiliScriptSpacing.item)
                    ) {
                        Text(
                            text = cleanThinking,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary,
                            modifier = Modifier.testTag("chat_thought_chain_body")
                        )
                    }
                }
            }
        }

        if (allSources.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = BiliScriptTouchMin)
                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                    .clickable(
                        role = Role.Button,
                        onClickLabel = if (sourcesExpanded) "收起参考来源" else "展开参考来源"
                    ) { sourcesExpanded = !sourcesExpanded }
                    .padding(vertical = BiliScriptSpacing.detail)
                    .testTag("chat_search_sources_toggle"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Icon(
                    imageVector = Icons.Outlined.Public,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(15.dp)
                )
                Text(
                    text = "联网参考来源 (${allSources.size})",
                    style = tabularNumberStyle(MaterialTheme.typography.labelMedium),
                    color = colors.textSecondary,
                    maxLines = 1,
                    modifier = Modifier.weight(1f)
                )
                Icon(
                    imageVector = if (sourcesExpanded) {
                        Icons.Outlined.ExpandMore
                    } else {
                        Icons.AutoMirrored.Outlined.KeyboardArrowRight
                    },
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(18.dp)
                )
            }

            AnimatedVisibility(visible = sourcesExpanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = BiliScriptSpacing.related)
                        .testTag("chat_search_sources_list"),
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                ) {
                    allSources.forEachIndexed { index, source ->
                        SearchSourceRow(
                            source = source,
                            index = index,
                            onOpenUrl = onOpenUrl
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ToolStepRow(step: ChatToolStep) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("chat_tool_step_${step.id}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        when (step.status) {
            "searching" -> CircularProgressIndicator(
                modifier = Modifier.size(14.dp),
                strokeWidth = 1.8.dp,
                color = colors.accent
            )
            "failed" -> Icon(
                imageVector = Icons.Outlined.ErrorOutline,
                contentDescription = "失败",
                tint = colors.danger,
                modifier = Modifier.size(15.dp)
            )
            else -> Icon(
                imageVector = Icons.Outlined.CheckCircleOutline,
                contentDescription = "完成",
                tint = colors.success,
                modifier = Modifier.size(15.dp)
            )
        }
        val querySuffix = step.query?.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
        val countSuffix = if (step.sources.isNotEmpty()) " (${step.sources.size})" else ""
        Text(
            text = "${step.displayName}$querySuffix$countSuffix",
            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
            color = colors.textSecondary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
    }
}

@Composable
private fun SearchSourceRow(
    source: ChatSearchSourceItem,
    index: Int,
    onOpenUrl: (String) -> Unit
) {
    val colors = BiliScriptTheme.colors
    val rowShape = RoundedCornerShape(BiliScriptRadius.sm)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = BiliScriptTouchMin)
            .clip(rowShape)
            .background(colors.surface3.copy(alpha = 0.65f))
            .clickable(
                enabled = source.url.isNotBlank(),
                role = Role.Button,
                onClickLabel = "打开来源链接"
            ) {
                if (source.url.isNotBlank()) onOpenUrl(source.url)
            }
            .padding(horizontal = BiliScriptSpacing.related, vertical = BiliScriptSpacing.detail)
            .testTag("chat_search_source_item_$index"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = source.displayDomain.uppercase(),
                style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.04.sp),
                color = colors.textFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (source.paid) {
                Text(
                    text = "付费源",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textFaint,
                    maxLines = 1
                )
            }
            if (source.url.isNotBlank()) {
                Icon(
                    imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                    contentDescription = null,
                    tint = colors.textFaint,
                    modifier = Modifier.size(13.dp)
                )
            }
        }
        Text(
            text = source.title,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
            color = colors.textPrimary,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
        if (source.snippet.isNotBlank()) {
            Text(
                text = source.snippet,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
