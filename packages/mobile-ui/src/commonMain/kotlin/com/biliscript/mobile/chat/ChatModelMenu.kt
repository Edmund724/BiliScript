package com.biliscript.mobile.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.reader.LocalCompactVideoReader
import com.biliscript.mobile.settings.ProviderItem
import com.biliscript.mobile.settings.ProviderLogo
import com.biliscript.mobile.settings.modelLabel
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.ReaderIcons
import kotlinx.serialization.Serializable

@Immutable
@Serializable
internal data class ThinkingView(
    val label: String,
    val entries: List<ThinkingEntry>,
    val hint: String?
)

@Immutable
@Serializable
internal data class ThinkingEntry(
    val level: String,
    val label: String,
    val effective: Boolean,
    val writesPreference: Boolean
)

@Immutable
internal data class ChatModelPicker(
    val choices: List<ChatModelChoice>,
    val active: ChatModelChoice?,
    val thinking: ThinkingView?,
    val overridesThinking: Boolean,
    val emptyLabel: String = "未配置平台"
)

@Immutable
internal data class ChatModelChoice(
    val provider: ProviderItem,
    val model: String
) {
    val providerId: String get() = provider.id
    val providerName: String get() = provider.name.ifBlank { provider.id }
    val shortLabel: String get() = provider.modelLabel(model)
}

internal fun resolveModelChoices(providers: List<ProviderItem>): List<ChatModelChoice> =
    providers.filter { it.chatAvailable }.flatMap { provider ->
        provider.models.map { ChatModelChoice(provider, it) }
    }

internal val LocalChatFollowUpControls = staticCompositionLocalOf { false }

@Composable
internal fun ChatModelMenu(
    picker: ChatModelPicker,
    busy: Boolean,
    onModelSelect: (ChatModelChoice) -> Unit,
    onThinkingLevelChange: (String) -> Unit,
    onManageModels: (() -> Unit)? = null,
    showFollowUps: Boolean = LocalChatFollowUpControls.current
) {
    val colors = BiliScriptTheme.colors
    val compactReader = LocalCompactVideoReader.current
    var modelMenuOpen by remember { mutableStateOf(false) }
    val activeModelChoice = picker.active
    val thinking = picker.thinking
    val showThinking = !showFollowUps && (!compactReader || (picker.overridesThinking &&
        thinking?.entries?.none { it.effective && it.level == "default" } == true))
    val groupedModels = remember(picker.choices) {
        picker.choices.groupBy { it.providerName }
    }
    Box {
        ChatModelSelector(
            label = activeModelChoice?.shortLabel ?: picker.emptyLabel,
            busy = busy,
            onClick = { modelMenuOpen = true },
            description = "选择模型与思考强度",
            expanded = modelMenuOpen,
            provider = activeModelChoice?.provider?.let { it.presetId.ifBlank { it.id } },
            thinking = thinking?.label?.takeIf { showThinking },
            highlightThinking = picker.overridesThinking
        )
        ChatFloatingMenu(
            expanded = modelMenuOpen,
            onDismissRequest = { modelMenuOpen = false },
            cornerRadius = if (colors.isEditorial) 16.dp else 20.dp,
            preferEndAligned = true,
            modifier = Modifier.widthIn(min = 252.dp, max = 304.dp)
        ) {
            if (groupedModels.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item)
                ) {
                    Text(
                        text = "暂未配置可用模型",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textFaint
                    )
                }
            } else {
                groupedModels.forEach { (providerName, providerChoices) ->
                    Row(
                        modifier = Modifier.padding(
                            start = BiliScriptSpacing.group,
                            end = BiliScriptSpacing.group,
                            top = BiliScriptSpacing.related,
                            bottom = BiliScriptSpacing.detail
                        ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
                    ) {
                        providerChoices.firstOrNull()?.let { choice ->
                            ProviderLogo(
                                presetId = choice.provider.presetId.ifBlank {
                                    choice.provider.id
                                },
                                boxSize = 16.dp,
                                markSize = 14.dp
                            )
                        }
                        Text(
                            text = providerName,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textFaint,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    providerChoices.forEach { choice ->
                        val isSelected = choice == activeModelChoice
                        DropdownMenuItem(
                            text = {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = choice.shortLabel,
                                        style = BiliScriptTheme.typography.option(false),
                                        color = colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.StartEllipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    if (isSelected) {
                                        Icon(
                                            imageVector = ReaderIcons.check,
                                            contentDescription = null,
                                            tint = colors.accent,
                                            modifier = Modifier
                                                .padding(start = BiliScriptSpacing.related)
                                                .size(16.dp)
                                        )
                                    }
                                }
                            },
                            onClick = {
                                modelMenuOpen = false
                                onModelSelect(choice)
                            },
                            modifier = Modifier
                                .semantics { selected = isSelected }
                                .testTag("chat_model_option_${choice.model}")
                        )
                    }
                }
            }

            if (thinking != null) {
                ThinkingOptions(thinking) { option ->
                    modelMenuOpen = false
                    if (option.writesPreference) onThinkingLevelChange(option.level)
                }
            }
            if (onManageModels != null) {
                HorizontalDivider(color = colors.border)
                DropdownMenuItem(
                    text = { Text("管理模型", style = MaterialTheme.typography.bodyMedium) },
                    leadingIcon = { Icon(ReaderIcons.settings, contentDescription = null, modifier = Modifier.size(18.dp)) },
                    onClick = {
                        modelMenuOpen = false
                        onManageModels()
                    },
                    modifier = Modifier.testTag("chat_manage_models")
                )
            }
        }
    }
}

@Composable
private fun ThinkingOptions(thinking: ThinkingView, onSelect: (ThinkingEntry) -> Unit) {
    val colors = BiliScriptTheme.colors
    HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = BiliScriptSpacing.detail))
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
            .testTag("chat_thinking_panel_section"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("思考强度", style = MaterialTheme.typography.labelMedium, color = colors.textSecondary)
            Text(thinking.label, style = BiliScriptTheme.typography.strongLabel, color = colors.textPrimary)
        }
        val entries = thinking.entries.filterNot { it.level == "inherit" }
        if (entries.isNotEmpty()) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surface2, RoundedCornerShape(BiliScriptRadius.md))
                    .padding(BiliScriptSpacing.detail),
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                entries.forEach { option ->
                    val selected = option.effective
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .weight(1f)
                            .widthIn(min = 40.dp)
                            .heightIn(min = 32.dp)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
                            .background(if (selected) colors.card else Color.Transparent)
                            .selectable(selected, role = Role.RadioButton) { onSelect(option) }
                            .padding(horizontal = BiliScriptSpacing.detail)
                            .testTag("chat_thinking_option_${option.level}")
                    ) {
                        Text(
                            text = option.label,
                            style = BiliScriptTheme.typography.compactOption(selected),
                            color = if (selected) colors.accent else colors.textSecondary
                        )
                    }
                }
            }
        }
        thinking.hint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary) }
    }
}
