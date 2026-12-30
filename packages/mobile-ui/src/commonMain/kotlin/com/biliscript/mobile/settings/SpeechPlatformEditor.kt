package com.biliscript.mobile.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.mobile.theme.BiliConfirmDialog
import com.biliscript.mobile.theme.BiliDangerButton
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliScriptTheme
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.ReaderIcons
import com.biliscript.mobile.theme.cardRadius

@Immutable
internal data class SpeechForm(
    val name: String,
    val baseUrl: String,
    val model: String,
    val voice: String,
    val normalizeNumbers: Boolean = false,
    val instructions: String = ""
)

@Immutable
internal data class SpeechEditorOptions(
    val id: String,
    val kind: String,
    val quota: String,
    val voices: List<SettingsOption<String>>,
    val savedBaseUrl: String?,
    val keyUrl: String
)

private class SpeechEditorDraft(initial: SpeechForm) {
    var form by mutableStateOf(initial)
    var secret by mutableStateOf(TextFieldState())
        private set

    fun discardCredential(): Boolean {
        val entered = secret.text.isNotBlank()
        secret.edit { replace(0, length, "") }
        // 新地址不能通过输入法撤销取回原地址的内容。
        secret = TextFieldState()
        return entered
    }

    fun submit(action: (SpeechForm, String) -> Unit) {
        val current = form
        action(
            SpeechForm(
                current.name.trim(),
                current.baseUrl.trim(),
                current.model.trim(),
                current.voice.trim(),
                current.normalizeNumbers,
                current.instructions.trim()
            ),
            secret.text.toString().trim()
        )
    }
}

@Composable
internal fun SpeechPlatformEditor(
    options: SpeechEditorOptions,
    initial: SpeechForm,
    busy: Boolean,
    error: String,
    previewing: Boolean,
    previewError: String,
    onOpenKeyPage: (String) -> Unit,
    onPreview: (SpeechForm, String) -> Unit,
    onStopPreview: () -> Unit,
    onSave: (SpeechForm, String) -> Unit,
    onDelete: () -> Unit,
    onClose: () -> Unit,
    fetchedVoices: List<SettingsOption<String>> = emptyList(),
    voicesLoading: Boolean = false,
    voicesNotice: String = "",
    onFetchVoices: ((SpeechForm, String) -> Unit)? = null
) {
    val colors = BiliScriptTheme.colors
    val id = options.id
    val kind = options.kind
    val draft = remember(id, kind, initial.baseUrl.trim()) { SpeechEditorDraft(initial) }
    val form = draft.form
    var deleting by remember(draft) { mutableStateOf(false) }
    var cleared by remember { mutableStateOf(false) }
    fun unbind() {
        onStopPreview()
        if (draft.discardCredential()) cleared = true
    }
    DisposableEffect(draft) { onDispose { unbind() } }

    AlertDialog(
        onDismissRequest = {
            if (!busy) {
                onStopPreview()
                onClose()
            }
        },
        shape = RoundedCornerShape(colors.cardRadius),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = if (id.isBlank()) "添加朗读平台" else "编辑朗读平台",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)) {
                Text(options.quota, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                SettingsTextField(
                    label = "平台名称",
                    value = form.name,
                    onValueChange = { draft.form = draft.form.copy(name = it) },
                    fieldTestTag = "tts_name"
                )
                val address = when (kind) {
                    "azure" -> "资源区域名"
                    "sambert" -> "北京业务空间 ID（可留空）"
                    "openai" -> "完整 HTTPS 语音合成地址"
                    else -> null
                }
                if (address != null) {
                    SettingsTextField(
                        label = address,
                        value = form.baseUrl,
                        onValueChange = {
                            if (it.trim() != draft.form.baseUrl.trim()) unbind()
                            draft.form = draft.form.copy(baseUrl = it)
                        },
                        fieldTestTag = "tts_url"
                    )
                }
                if (kind == "openai") {
                    SettingsTextField("模型", form.model, { draft.form = draft.form.copy(model = it) }, fieldTestTag = "tts_model")
                    SettingsTextField(
                        label = "音色",
                        value = form.voice,
                        onValueChange = { draft.form = draft.form.copy(voice = it) },
                        placeholder = "留空使用自动音色",
                        fieldTestTag = "tts_custom_voice"
                    )
                    SettingsTextField(
                        label = "音色描述（可选）",
                        value = form.instructions,
                        onValueChange = { draft.form = draft.form.copy(instructions = it) },
                        placeholder = "如：female, low pitch, 四川话",
                        fieldTestTag = "tts_instructions"
                    )
                } else if (kind == "moss") {
                    if (onFetchVoices != null) {
                        BiliSecondaryButton(
                            text = if (voicesLoading) "拉取音色中…" else "拉取音色列表",
                            onClick = { draft.submit(onFetchVoices) },
                            enabled = !busy && !voicesLoading,
                            modifier = Modifier.testTag("tts_fetch_voices")
                        )
                    }
                    if (fetchedVoices.isNotEmpty()) {
                        SettingsPickerRow(
                            "音色列表",
                            fetchedVoices,
                            form.voice,
                            { draft.form = draft.form.copy(voice = it) }
                        )
                    }
                    if (voicesNotice.isNotBlank()) {
                        Text(voicesNotice, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                    }
                    SettingsTextField(
                        label = "音色 ID（voice_id）",
                        value = form.voice,
                        onValueChange = { draft.form = draft.form.copy(voice = it) },
                        placeholder = "选择上方音色或手动输入 voice_id",
                        fieldTestTag = "tts_custom_voice"
                    )
                } else {
                    SettingsPickerRow("音色", options.voices, form.voice, { draft.form = draft.form.copy(voice = it) })
                }
                val hint = when {
                    form.baseUrl.trim() == options.savedBaseUrl -> "留空保留原密钥"
                    kind == "openai" -> "可选，修改地址后请重新填写"
                    kind == "azure" -> "请填写 Azure 语音资源密钥"
                    kind == "moss" -> "请填写 MOSS API Key"
                    kind == "mimo" -> "填写普通 API Key（Token Plan 不通用）"
                    else -> "留空复用已启用的同平台官方 API Key"
                }
                SettingsSecretField(
                    label = "API Key",
                    state = draft.secret,
                    supportingText = if (cleared && draft.secret.text.isBlank()) {
                        "平台或地址已更改，已清除未保存的密钥。$hint"
                    } else hint,
                    fieldTestTag = "tts_key"
                )
                if (options.keyUrl.isNotBlank()) {
                    BiliSecondaryButton(text = "获取 API Key", onClick = { onOpenKeyPage(options.keyUrl) })
                }
                BiliSecondaryButton(
                    text = if (previewing) "停止试听" else "试听",
                    onClick = { if (previewing) onStopPreview() else draft.submit(onPreview) },
                    enabled = !busy,
                    leadingIcon = {
                        Icon(
                            imageVector = if (previewing) ReaderIcons.stopCircle else ReaderIcons.volumeUp,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    },
                    modifier = Modifier.testTag("tts_editor_preview")
                )
                val shownError = if (previewError.isNotBlank()) previewError else error
                if (shownError.isNotBlank()) Text(shownError, style = MaterialTheme.typography.bodySmall, color = colors.danger)
                if (id.isNotBlank()) BiliDangerButton(
                    text = "删除平台",
                    onClick = {
                        onStopPreview()
                        deleting = true
                    },
                    enabled = !busy
                )
            }
        },
        confirmButton = {
            BiliPrimaryButton(
                text = "保存",
                onClick = {
                    onStopPreview()
                    draft.submit(onSave)
                },
                enabled = !busy,
                modifier = Modifier.testTag("tts_save")
            )
        },
        dismissButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = {
                    onStopPreview()
                    onClose()
                },
                enabled = !busy
            )
        }
    )
    if (deleting) BiliConfirmDialog(
        "删除朗读平台", "将移除平台和独立保存的密钥。若正在使用，将切回系统语音。", "删除",
        {
            deleting = false
            onStopPreview()
            onDelete()
        },
        { deleting = false },
        destructive = true
    )
}
