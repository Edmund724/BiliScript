package com.biliscript.mobile.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliScriptRadius
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliScriptTouchMin
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.BiliStatusDot
import com.biliscript.mobile.theme.BiliStatusTone
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.biliVerticalScroll
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.tabularNumberStyle

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProviderModelList(
    draft: ProviderForm,
    status: ProviderEditorStatus,
    remoteModels: List<String>,
    customModelInput: String,
    onCustomModelInput: (String) -> Unit,
    onDraftChange: (ProviderForm) -> Unit,
    onFetchRemoteModels: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    var remoteModelFilter by rememberSaveable(draft.presetId) { mutableStateOf("") }

    SettingsGroupCard(
        title = "模型列表",
        trailing = {
            BiliSecondaryButton(
                text = "拉取远端模型",
                onClick = onFetchRemoteModels,
                enabled = status.baseUrlError == null && !status.saving && !status.testing,
                busy = status.fetchingModels,
                leadingIcon = {
                    Icon(
                        imageVector = ReaderIcons.refresh,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = Modifier.testTag("provider_fetch_models_button")
            )
        }
    ) {
        if (draft.models.isNotEmpty()) {
            if (draft.models.size > 1) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "已选模型",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                    Text(
                        text = "${draft.models.size}",
                        style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                        color = colors.textFaint
                    )
                }
                Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                draft.models.forEach { modelId ->
                    Surface(
                        shape = RoundedCornerShape(BiliScriptRadius.pill),
                        color = colors.surface2,
                        border = BorderStroke(1.dp, colors.border),
                        tonalElevation = 0.dp,
                        shadowElevation = 0.dp,
                        modifier = Modifier
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.pill))
                            .clickable(role = Role.Button) {
                                onDraftChange(draft.copy(models = draft.models - modelId))
                            }
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail),
                            modifier = Modifier.padding(
                                horizontal = BiliScriptSpacing.item,
                                vertical = BiliScriptSpacing.detail
                            )
                        ) {
                            Text(
                                text = modelId,
                                style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                color = colors.textPrimary,
                                maxLines = 1,
                                overflow = TextOverflow.StartEllipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Icon(
                                imageVector = ReaderIcons.close,
                                contentDescription = "移除 $modelId",
                                tint = colors.textSecondary,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                }
            }
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
        ) {
            SettingsTextField(
                label = "手动添加模型 ID",
                value = customModelInput,
                onValueChange = onCustomModelInput,
                placeholder = "例如 deepseek-chat / gpt-4o",
                monospace = true,
                modifier = Modifier.weight(1f),
                fieldTestTag = "provider_custom_model_input"
            )
            BiliSecondaryButton(
                text = "添加",
                enabled = customModelInput.trim().isNotEmpty(),
                onClick = {
                    val candidate = customModelInput.trim()
                    if (candidate.isNotEmpty() && candidate !in draft.models) {
                        onDraftChange(draft.copy(models = draft.models + candidate))
                    }
                    onCustomModelInput("")
                },
                leadingIcon = {
                    Icon(
                        imageVector = ReaderIcons.add,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp)
                    )
                },
                modifier = Modifier.testTag("provider_custom_model_add")
            )
        }

        status.remoteModelsFailure?.let {
            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
            ProviderFailureBanner(it, testTag = "provider_remote_models_error")
        }

        if (remoteModels.isNotEmpty()) {
            SettingsDivider()
            val filteredRemote = remember(remoteModels, remoteModelFilter) {
                val q = remoteModelFilter.trim().lowercase()
                if (q.isEmpty()) remoteModels else remoteModels.filter { it.lowercase().contains(q) }
            }
            SettingsTextField(
                label = "筛选远端模型（${filteredRemote.size} / ${remoteModels.size}）",
                value = remoteModelFilter,
                onValueChange = { remoteModelFilter = it },
                placeholder = "输入模型关键词筛选...",
                fieldTestTag = "provider_remote_model_filter"
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 260.dp)
                    .biliVerticalScroll(compact = true),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
            ) {
                filteredRemote.forEach { modelId ->
                    val checked = modelId in draft.models
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = BiliScriptTouchMin)
                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                            .background(if (checked) colors.accentSoft else colors.surface2)
                            .clickable(role = Role.Checkbox) {
                                val nextModels = if (checked) {
                                    draft.models - modelId
                                } else {
                                    draft.models + modelId
                                }
                                onDraftChange(draft.copy(models = nextModels))
                            }
                            .padding(horizontal = BiliScriptSpacing.related),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = null,
                            colors = CheckboxDefaults.colors(
                                checkedColor = colors.accent,
                                checkmarkColor = colors.onAccent,
                                uncheckedColor = colors.textSecondary
                            )
                        )
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                        Text(
                            text = modelId,
                            style = codeTextStyle(MaterialTheme.typography.bodySmall),
                            color = if (checked) colors.accent else colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.StartEllipsis,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun ProviderFailureBanner(failure: ProviderFailure, testTag: String) {
    val colors = BiliScriptTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BiliScriptRadius.md))
            .background(colors.warnSoft)
            .testTag(testTag)
            .padding(BiliScriptSpacing.item),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
    ) {
        BiliStatusDot(
            label = failure.title,
            tone = BiliStatusTone.WARN
        )
        Text(
            text = failure.message,
            style = MaterialTheme.typography.bodySmall,
            color = colors.textPrimary
        )
    }
}
