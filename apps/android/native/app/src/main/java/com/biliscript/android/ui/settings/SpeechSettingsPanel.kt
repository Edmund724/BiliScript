package com.biliscript.android.ui.settings

import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import com.biliscript.android.ReaderHost
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.android.ui.chat.rememberChatSpeech
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private fun JSONArray.rows() = List(length()) { getJSONObject(it) }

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
internal fun SpeechSettingsPanel(host: ReaderHost) {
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
    if (error.isNotBlank() && editing == null) {
        TextButton(onClick = { update(JSONObject()) }) { Text(error) }
    }
    val data = state ?: return
    val rows = data.getJSONArray("providers").rows()
    val presets = data.getJSONArray("presets").rows()
    fun preset(row: JSONObject) = presets.first { it.getString("kind") == row.getString("kind") }
    val active = data.getString("activeId")
    val selected = rows.firstOrNull { it.getString("id") == active }
    SettingsGroupCard("朗读") {
        SettingsPickerRow(
            "朗读平台", listOf(SettingsOption("", "系统语音")) + rows.map {
                SettingsOption(it.getString("id"), it.getString("name"), preset(it).getString("quota"))
            }, active, { update(JSONObject().put("activeId", it)) }, enabled = !busy, testTag = "tts_active",
            searchKey = "tts.platform"
        )
        if (selected == null) SystemVoices(data.getString("voice")) { update(JSONObject().put("voice", it)) }
        SettingsPickerRow(
            "语速", listOf(.5, .75, 1.0, 1.25, 1.5, 1.75, 2.0).map { SettingsOption(it, "$it×") },
            data.getDouble("rate"), { update(JSONObject().put("rate", it)) }, enabled = !busy,
            searchKey = "tts.rate"
        )
        SettingsPickerRow(
            "音量", (1..10).map { SettingsOption(it / 10.0, "${it * 10}%") }, data.getDouble("volume"),
            { update(JSONObject().put("volume", it)) }, enabled = !busy,
            searchKey = "tts.volume"
        )
        val playing = speech.activeMessageId != null
        SettingsEntryRow(
            if (playing) Icons.Outlined.StopCircle else Icons.AutoMirrored.Outlined.VolumeUp,
            if (playing) "停止试听" else "试听",
            selected?.let { "朗读文字会发送给所选平台。" + preset(it).getString("quota") }
                ?: "由设备的语音引擎合成，部分音色需要联网。",
            { speech.toggle("preview", "欢迎使用文摘。这是当前的朗读音色。") },
            enabled = !busy, testTag = "tts_preview", searchKey = "tts.preview"
        )
    }
    SettingsGroupCard("云端平台") {
        rows.forEach { row ->
            SettingsEntryRow(Icons.Outlined.Edit, row.getString("name"), row.getString("voice"), {
                editing = row
            }, enabled = !busy)
        }
        SettingsEntryRow(Icons.Outlined.Add, "添加朗读平台", "官方预设或自定义兼容接口", {
            adding = true
        }, enabled = !busy, testTag = "tts_add", searchKey = "tts.addProvider")
    }
    if (adding) SettingsOptionPickerDialog(
        "添加朗读平台",
        presets.map { SettingsOption(it.getString("kind"), it.getString("name"), it.getString("quota")) },
        "", { kind ->
            adding = false
            editing = presets.first { it.getString("kind") == kind }
        }, { adding = false }
    )
    editing?.let { row ->
        SpeechEditor(row, preset(row), busy, error, ::update) {
            editing = null
            error = ""
        }
    }
}

@Composable
private fun SpeechEditor(
    row: JSONObject, preset: JSONObject, busy: Boolean, error: String,
    save: (JSONObject) -> Unit, close: () -> Unit
) {
    val id = row.optString("id")
    val kind = row.getString("kind")
    val uri = LocalUriHandler.current
    var name by remember { mutableStateOf(row.getString("name")) }
    var baseUrl by remember { mutableStateOf(row.getString("baseUrl")) }
    var model by remember { mutableStateOf(row.getString("model")) }
    var voice by remember { mutableStateOf(row.getString("voice")) }
    var key by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf(false) }
    val colors = BiliScriptTheme.colors
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        containerColor = colors.elevated,
        title = { Text(if (id.isBlank()) "添加朗读平台" else "编辑朗读平台") },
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
                        "音色", List(voices.length()) { i -> voices.getString(i).let { SettingsOption(it, it) } },
                        voice, { voice = it }
                    )
                }
                val hint = when {
                    row.optBoolean("hasKey") && baseUrl.trim() == row.getString("baseUrl") -> "留空保留原密钥"
                    kind == "openai" -> "可选，修改地址后请重新填写"
                    kind == "azure" -> "请填写 Azure 语音资源密钥"
                    else -> "留空复用已启用的同平台官方 API Key"
                }
                SettingsTextField("API Key", key, { key = it }, supportingText = hint, isSecret = true, fieldTestTag = "tts_key")
                val link = preset.getString("keyUrl")
                if (link.isNotBlank()) TextButton(onClick = { uri.openUri(link) }) { Text("获取 API Key") }
                if (id.isNotBlank()) TextButton(onClick = { deleting = true }, enabled = !busy) { Text("删除平台") }
                if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val provider = JSONObject().put("id", id).put("kind", kind).put("name", name.trim())
                    .put("baseUrl", baseUrl.trim()).put("model", model.trim()).put("voice", voice.trim())
                save(JSONObject().put("provider", provider).put("apiKey", key.trim()))
            }, enabled = !busy, modifier = Modifier.testTag("tts_save")) { Text("保存") }
        },
        dismissButton = { TextButton(onClick = close, enabled = !busy) { Text("取消") } }
    )
    if (deleting) BiliConfirmDialog(
        "删除朗读平台", "将移除平台和独立保存的密钥。若正在使用，将切回系统语音。", "删除",
        { deleting = false; save(JSONObject().put("remove", id)) }, { deleting = false }, destructive = true
    )
}
