package com.biliscript.android.ui.settings

import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biliscript.android.ReaderHost
import com.biliscript.android.SpeechFailure
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.android.ui.chat.playAudio
import com.biliscript.android.ui.chat.rememberChatSpeech
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.cardRadius
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

private const val SPEECH_PREVIEW_TEXT = "欢迎使用文摘。这是当前的朗读音色。"

private fun JSONArray.rows() = List(length()) { getJSONObject(it) }

private fun ttsLogoId(kind: String): String = when (kind) {
    "sambert" -> "qwen"
    else -> kind
}

private fun ttsAddress(row: JSONObject, preset: JSONObject): String {
    val kind = row.optString("kind")
    val baseUrl = row.optString("baseUrl").trim()
    if (kind == "azure") return baseUrl
    if (kind == "sambert") return baseUrl.ifBlank { "dashscope.aliyuncs.com" }
    val raw = baseUrl.ifBlank { preset.optString("baseUrl") }
    return runCatching { URI(raw).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: raw
}

private fun ttsVoiceLabel(preset: JSONObject, voice: String): String =
    preset.optJSONObject("voiceLabels")?.optString(voice)?.takeIf { it.isNotBlank() } ?: voice

@Composable
private fun SystemVoices(selected: String, onSelect: (String) -> Unit) {
    val context = LocalContext.current.applicationContext
    var voices by remember { mutableStateOf(emptyList<String>()) }
    DisposableEffect(context) {
        var engine: TextToSpeech? = null
        engine = TextToSpeech(context) { status ->
            if (status == TextToSpeech.SUCCESS) Handler(Looper.getMainLooper()).post {
                voices = engine?.voices.orEmpty().map { it.name }.sorted()
            }
        }
        onDispose {
            engine?.shutdown()
            engine = null
        }
    }
    SettingsPickerRow(
        "系统音色", listOf(SettingsOption("", "跟随系统")) + voices.map { SettingsOption(it, it) },
        selected.takeIf { it in voices }.orEmpty(), onSelect, enabled = voices.isNotEmpty(),
        searchKey = "tts.voice"
    )
}

@Composable
internal fun SpeechSettingsPanel(host: ReaderHost, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var state by remember(host) { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<JSONObject?>(null) }
    var adding by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val speech = rememberChatSpeech(host, host = host)
    fun update(edit: JSONObject) {
        if (busy) return
        busy = true
        error = ""
        if (edit.length() > 0) ChatSpeech.stopActive()
        scope.launch {
            try {
                val response = JSONObject(host.dispatch("speechSettings", JSONArray().put(edit)))
                error = response.optString("error")
                if (error.isEmpty()) {
                    state = response
                    editing = null
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = "无法访问语音合成设置，请重试。"
            } finally {
                busy = false
            }
        }
    }
    LaunchedEffect(host) { update(JSONObject()) }
    val data = state
    if (data == null) {
        if (error.isNotBlank()) {
            SettingsGroupCard(title = "语音合成", modifier = modifier) {
                Text(error, style = MaterialTheme.typography.bodyMedium, color = BiliScriptTheme.colors.danger)
                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                BiliSecondaryButton(text = "重试", onClick = { update(JSONObject()) })
            }
        }
        return
    }
    val rows = data.getJSONArray("providers").rows()
    val presets = data.getJSONArray("presets").rows()
    fun preset(row: JSONObject) = presets.first { it.getString("kind") == row.getString("kind") }
    val active = data.getString("activeId")
    val selected = rows.firstOrNull { it.getString("id") == active }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .testTag("settings_panel_tts"),
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        if (error.isNotBlank() && editing == null) {
            SettingsGroupCard(title = "语音合成") {
                Text(error, style = MaterialTheme.typography.bodyMedium, color = BiliScriptTheme.colors.danger)
                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                BiliSecondaryButton(text = "重试", onClick = { update(JSONObject()) })
            }
        }
        SettingsGroupCard(
            title = "朗读平台",
            contentPadding = PaddingValues(0.dp),
            trailing = {
                BiliSecondaryButton(
                    text = "添加平台",
                    onClick = { adding = true },
                    enabled = !busy,
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.Add,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp)
                        )
                    },
                    modifier = Modifier
                        .testTag("tts_add")
                        .settingsSearchAnchor("tts.addProvider")
                )
            }
        ) {
            if (rows.isEmpty()) {
                Text(
                    text = "添加朗读平台后，可在概览、字幕和对话中使用云端音色朗读。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = BiliScriptTheme.colors.textSecondary,
                    modifier = Modifier.padding(BiliScriptSpacing.group)
                )
            } else {
                rows.forEachIndexed { index, row ->
                    if (index > 0) {
                        SettingsRowDivider(
                            startIndent = BiliScriptSpacing.group + ProviderLogoSize + BiliScriptSpacing.item
                        )
                    }
                    SpeechProviderRow(
                        row = row,
                        preset = preset(row),
                        isActive = row.getString("id") == active,
                        enabled = !busy,
                        onEdit = { editing = row },
                        onDelete = { update(JSONObject().put("remove", row.getString("id"))) }
                    )
                }
            }
        }
        SettingsGroupCard(title = "朗读设置") {
            SettingsPickerRow(
                title = "默认朗读平台",
                options = listOf(SettingsOption("", "系统语音")) + rows.map { row ->
                    SettingsOption(
                        value = row.getString("id"),
                        label = row.getString("name"),
                        description = preset(row).getString("quota"),
                        leadingIcon = { ProviderLogo(ttsLogoId(row.getString("kind"))) }
                    )
                },
                selected = active,
                onSelect = { update(JSONObject().put("activeId", it)) },
                enabled = !busy,
                testTag = "tts_active",
                searchKey = "tts.platform"
            )
            if (selected == null) {
                SettingsDivider()
                SystemVoices(data.getString("voice")) { update(JSONObject().put("voice", it)) }
            }
            SettingsDivider()
            SettingsPickerRow(
                title = "语速",
                options = listOf(.5, .75, 1.0, 1.25, 1.5, 1.75, 2.0).map { SettingsOption(it, "$it×") },
                selected = data.getDouble("rate"),
                onSelect = { update(JSONObject().put("rate", it)) },
                enabled = !busy,
                searchKey = "tts.rate"
            )
            SettingsDivider()
            SettingsPickerRow(
                title = "音量",
                options = (1..10).map { SettingsOption(it / 10.0, "${it * 10}%") },
                selected = data.getDouble("volume"),
                onSelect = { update(JSONObject().put("volume", it)) },
                enabled = !busy,
                searchKey = "tts.volume"
            )
            SettingsDivider()
            val playing = speech.activeMessageId != null
            SettingsEntryRow(
                icon = if (playing) Icons.Outlined.StopCircle else Icons.AutoMirrored.Outlined.VolumeUp,
                title = if (playing) "停止试听" else "试听",
                subtitle = selected?.let { "朗读文字会发送给所选平台。" + preset(it).getString("quota") }
                    ?: "由设备的语音引擎合成，部分音色需要联网。",
                onClick = { speech.toggle("preview", SPEECH_PREVIEW_TEXT) },
                enabled = !busy,
                testTag = "tts_preview",
                searchKey = "tts.preview"
            )
        }
    }
    if (adding) SettingsOptionPickerDialog(
        "添加朗读平台",
        presets.map {
            val kind = it.getString("kind")
            SettingsOption(
                value = kind,
                label = it.getString("name"),
                description = it.getString("quota"),
                leadingIcon = { ProviderLogo(ttsLogoId(kind)) }
            )
        },
        "", { kind ->
            adding = false
            editing = presets.first { it.getString("kind") == kind }
        }, { adding = false }
    )
    editing?.let { row ->
        SpeechEditor(
            host = host,
            row = row,
            preset = preset(row),
            rate = data.getDouble("rate"),
            volume = data.getDouble("volume"),
            busy = busy,
            error = error,
            save = ::update,
            close = {
                editing = null
                error = ""
            }
        )
    }
}

@Composable
private fun SpeechProviderRow(
    row: JSONObject,
    preset: JSONObject,
    isActive: Boolean,
    enabled: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    val id = row.optString("id")
    val kind = row.getString("kind")
    val name = row.getString("name").ifBlank { id }
    val address = remember(row.toString()) { ttsAddress(row, preset) }
    val voice = ttsVoiceLabel(preset, row.getString("voice"))
    val hasKey = row.optBoolean("hasKey")
    val summary = listOfNotNull(
        voice.takeIf { it.isNotBlank() },
        if (hasKey) "已配置密钥" else "未配置密钥"
    ).joinToString(" · ")
    var showActions by remember(id) { mutableStateOf(false) }
    var confirmDelete by remember(id) { mutableStateOf(false) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("tts_row_$id")
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = "编辑 $name", onClick = onEdit)
            .heightIn(min = 88.dp)
            .padding(
                start = BiliScriptSpacing.group,
                end = BiliScriptSpacing.detail,
                top = BiliScriptSpacing.item,
                bottom = BiliScriptSpacing.item
            ),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ProviderLogo(ttsLogoId(kind))
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = BiliScriptSpacing.item),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.detail)
        ) {
            Text(
                text = name,
                style = BiliScriptTheme.typography.emphasizedBody,
                color = colors.textPrimary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            if (isActive) {
                BiliStatusDot(
                    label = "使用中",
                    tone = BiliStatusTone.ACCENT,
                    modifier = Modifier.testTag("tts_active_badge_$id")
                )
            }
            if (address.isNotBlank()) {
                Text(
                    text = address,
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
                    color = if (!hasKey && kind != "openai") colors.warn else colors.textSecondary
                )
            }
        }
        Box {
            BiliTouchIconButton(
                onClick = { showActions = true },
                contentDescription = "$name 的更多操作",
                enabled = enabled,
                tint = colors.textSecondary
            ) {
                Icon(Icons.Outlined.MoreVert, contentDescription = null)
            }
            DropdownMenu(
                expanded = showActions,
                onDismissRequest = { showActions = false },
                containerColor = colors.elevated
            ) {
                DropdownMenuItem(
                    text = { Text("编辑", color = colors.textPrimary) },
                    leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null, tint = colors.textSecondary) },
                    onClick = {
                        showActions = false
                        onEdit()
                    },
                    modifier = Modifier.testTag("tts_edit_$id")
                )
                DropdownMenuItem(
                    text = { Text("删除", color = colors.danger) },
                    leadingIcon = { Icon(Icons.Outlined.DeleteOutline, contentDescription = null, tint = colors.danger) },
                    onClick = {
                        showActions = false
                        confirmDelete = true
                    },
                    modifier = Modifier.testTag("tts_delete_$id")
                )
            }
        }
    }
    if (confirmDelete) BiliConfirmDialog(
        title = "删除朗读平台「$name」？",
        message = "将移除平台和独立保存的密钥。若正在使用，将切回系统语音。",
        confirmLabel = "删除",
        destructive = true,
        onConfirm = {
            confirmDelete = false
            onDelete()
        },
        onDismiss = { confirmDelete = false }
    )
}

@Composable
private fun SpeechEditor(
    host: ReaderHost,
    row: JSONObject,
    preset: JSONObject,
    rate: Double,
    volume: Double,
    busy: Boolean,
    error: String,
    save: (JSONObject) -> Unit,
    close: () -> Unit
) {
    val id = row.optString("id")
    val kind = row.getString("kind")
    val uri = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(row.getString("name")) }
    var baseUrl by remember { mutableStateOf(row.getString("baseUrl")) }
    var model by remember { mutableStateOf(row.getString("model")) }
    var voice by remember { mutableStateOf(row.getString("voice")) }
    var key by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf(false) }
    var previewing by remember { mutableStateOf(false) }
    var previewError by remember { mutableStateOf("") }
    var previewJob by remember { mutableStateOf<Job?>(null) }
    var previewGeneration by remember { mutableStateOf(0) }
    val colors = BiliScriptTheme.colors

    fun stopPreview() {
        previewGeneration += 1
        previewJob?.cancel()
        previewJob = null
        previewing = false
        previewError = ""
    }

    fun buildDraftProvider(): JSONObject {
        val draftBaseUrl = if (kind == "gemini" || kind == "mimo") preset.optString("baseUrl") else baseUrl.trim()
        val draftModel = if (kind == "openai") model.trim() else preset.optString("model")
        return JSONObject()
            .put("id", id)
            .put("kind", kind)
            .put("name", name.trim())
            .put("baseUrl", draftBaseUrl)
            .put("model", draftModel)
            .put("voice", voice.trim())
    }

    fun togglePreview() {
        if (previewJob?.isActive == true) {
            stopPreview()
            return
        }
        val provider = buildDraftProvider()
        val draftKey = key.trim()
        previewError = ""
        ChatSpeech.stopActive()
        previewGeneration += 1
        val generation = previewGeneration
        previewing = true
        previewJob = scope.launch {
            try {
                val bytes = host.previewSpeechDraft(provider, draftKey, SPEECH_PREVIEW_TEXT)
                playAudio(bytes, rate.toFloat(), volume.toFloat())
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (previewGeneration == generation) {
                    previewError = (e as? SpeechFailure)?.notice
                        ?: e.message?.takeIf { it.isNotBlank() }
                        ?: "试听失败，请检查平台设置与网络。"
                }
            } finally {
                if (previewGeneration == generation) {
                    previewing = false
                    previewJob = null
                }
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose { stopPreview() }
    }

    AlertDialog(
        onDismissRequest = {
            if (!busy) {
                stopPreview()
                close()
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
                Text(preset.getString("quota"), style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                SettingsTextField("平台名称", name, { name = it }, fieldTestTag = "tts_name")
                val address = when (kind) {
                    "azure" -> "资源区域名"
                    "sambert" -> "北京业务空间 ID（可留空）"
                    "openai" -> "完整 HTTPS 语音合成地址"
                    else -> null
                }
                if (address != null) SettingsTextField(address, baseUrl, { baseUrl = it }, fieldTestTag = "tts_url")
                if (kind == "openai") {
                    SettingsTextField("模型", model, { model = it })
                    SettingsTextField("音色", voice, { voice = it })
                } else {
                    val voices = preset.getJSONArray("voices")
                    SettingsPickerRow(
                        "音色", List(voices.length()) { i ->
                            voices.getString(i).let { SettingsOption(it, ttsVoiceLabel(preset, it)) }
                        },
                        voice, { voice = it }
                    )
                }
                val hint = when {
                    row.optBoolean("hasKey") && baseUrl.trim() == row.getString("baseUrl") -> "留空保留原密钥"
                    kind == "openai" -> "可选，修改地址后请重新填写"
                    kind == "azure" -> "请填写 Azure 语音资源密钥"
                    kind == "mimo" -> "填写普通 API Key（Token Plan 不通用）"
                    else -> "留空复用已启用的同平台官方 API Key"
                }
                SettingsTextField("API Key", key, { key = it }, supportingText = hint, isSecret = true, fieldTestTag = "tts_key")
                val link = preset.getString("keyUrl")
                if (link.isNotBlank()) BiliSecondaryButton(text = "获取 API Key", onClick = { uri.openUri(link) })
                BiliSecondaryButton(
                    text = if (previewing) "停止试听" else "试听",
                    onClick = ::togglePreview,
                    enabled = !busy,
                    leadingIcon = {
                        Icon(
                            imageVector = if (previewing) Icons.Outlined.StopCircle else Icons.AutoMirrored.Outlined.VolumeUp,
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
                        stopPreview()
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
                    stopPreview()
                    val provider = JSONObject().put("id", id).put("kind", kind).put("name", name.trim())
                        .put("baseUrl", baseUrl.trim()).put("model", model.trim()).put("voice", voice.trim())
                    save(JSONObject().put("provider", provider).put("apiKey", key.trim()))
                },
                enabled = !busy,
                modifier = Modifier.testTag("tts_save")
            )
        },
        dismissButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = {
                    stopPreview()
                    close()
                },
                enabled = !busy
            )
        }
    )
    if (deleting) BiliConfirmDialog(
        "删除朗读平台", "将移除平台和独立保存的密钥。若正在使用，将切回系统语音。", "删除",
        {
            deleting = false
            stopPreview()
            save(JSONObject().put("remove", id))
        },
        { deleting = false },
        destructive = true
    )
}
