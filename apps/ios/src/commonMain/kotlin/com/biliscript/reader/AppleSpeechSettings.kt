package com.biliscript.reader

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalUriHandler
import com.biliscript.mobile.settings.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private fun JsonObject.label(voice: String) =
    this["voiceLabels"]?.jsonObject?.get(voice)?.jsonPrimitive?.content ?: voice

private fun JsonObject.speechProvider(preset: JsonObject): SpeechProvider {
    val base = string("baseUrl")
    val kind = string("kind")
    return SpeechProvider(
        id = string("id"), kind = kind, name = string("name"),
        address = when (kind) {
            "sambert" -> base.ifEmpty { "dashscope.aliyuncs.com" }
            "azure" -> base
            else -> base.substringAfter("://").substringBefore('/')
        },
        voice = preset.label(string("voice")), quota = preset.string("quota"),
        hasKey = getValue("hasKey").jsonPrimitive.boolean,
        uploadNotice = "每次云端朗读（包括自动朗读）前都会请你确认。确认后文字会发送给所选平台，可能产生费用。"
    )
}

private fun JsonObject.editor(preset: JsonObject): SpeechEditorOptions = SpeechEditorOptions(
    id = this["id"]?.jsonPrimitive?.content.orEmpty(),
    kind = string("kind"),
    quota = preset.string("quota"),
    voices = preset.getValue("voices").jsonArray.map {
        val voice = it.jsonPrimitive.content
        SettingsOption(voice, preset.label(voice))
    },
    keyUrl = preset.string("keyUrl"),
    savedBaseUrl = string("baseUrl").takeIf { this["hasKey"]?.jsonPrimitive?.boolean == true }
)

@Composable
internal fun AppleSpeechPreferences(
    settings: suspend (JsonObject, String) -> JsonObject,
    player: ReaderSpeech,
    preview: (JsonObject, String) -> Unit,
    previewError: String,
    systemVoice: @Composable (String, (String) -> Unit) -> Unit
) {
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf<JsonObject?>(null) }
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }

    fun update(edit: JsonObject = buildJsonObject {}, key: String = "") {
        if (busy) return
        player.stop()
        busy = true
        error = ""
        scope.launch {
            try {
                state = settings(edit, key)
                editing = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = (failure as? SpeechFailure)?.notice ?: "无法访问语音合成设置，请重试。"
            } finally {
                busy = false
            }
        }
    }
    fun edit(row: JsonObject?) {
        player.stop()
        error = ""
        editing = row
    }

    LaunchedEffect(Unit) { update() }
    val data = state
    if (data == null) {
        if (error.isNotBlank()) SpeechSettingsError(error, onRetry = { update() })
        return
    }
    val rows = remember(data) { data.getValue("providers").jsonArray.map { it.jsonObject } }
    val presets = remember(data) { data.getValue("presets").jsonArray.associate { it.jsonObject.string("kind") to it.jsonObject } }
    fun preset(row: JsonObject) = presets.getValue(row.string("kind"))

    SpeechPreferences(
        rows = remember(data) { rows.map { it.speechProvider(preset(it)) } },
        presets = remember(data) {
            presets.values.map { SpeechPreset(it.string("kind"), it.string("name"), it.string("quota")) }
        },
        active = data.string("activeId"),
        rate = data.getValue("rate").jsonPrimitive.double,
        volume = data.getValue("volume").jsonPrimitive.double,
        playing = player.active == "preview",
        busy = busy,
        error = if (editing == null) error else "",
        onRetry = { update() },
        onAdd = { edit(presets.getValue(it)) },
        onEdit = { edit(rows[it]) },
        onDelete = { update(buildJsonObject { put("remove", it) }) },
        onProviderChange = { update(buildJsonObject { put("activeId", it) }) },
        onRateChange = { update(buildJsonObject { put("rate", it) }) },
        onVolumeChange = { update(buildJsonObject { put("volume", it) }) },
        onTogglePreview = { player.toggle("preview", SPEECH_PREVIEW_TEXT) }
    ) {
        systemVoice(data.string("voice")) { update(buildJsonObject { put("voice", it) }) }
    }

    editing?.let { row ->
        val uri = LocalUriHandler.current
        val options = remember(row) { row.editor(preset(row)) }
        var form by remember(row) {
            mutableStateOf(SpeechForm(row.string("name"), row.string("baseUrl"), row.string("model"), row.string("voice")))
        }
        val secret = remember(row) { TextFieldState() }
        fun draft() = buildJsonObject {
            putJsonObject("provider") {
                put("id", options.id)
                put("kind", options.kind)
                put("name", form.name.trim())
                put("baseUrl", form.baseUrl.trim())
                put("model", form.model.trim())
                put("voice", form.voice.trim())
            }
        }
        SpeechPlatformEditor(
            options = options, form = form, onFormChange = { form = it },
            secret = secret, busy = busy, error = error,
            previewing = player.active == "draft", previewError = previewError,
            onOpenKeyPage = uri::openUri,
            onTogglePreview = {
                if (player.active == "draft") player.stop()
                else preview(draft(), secret.text.toString())
            },
            onStopPreview = player::stop,
            onSave = { update(draft(), secret.text.toString()) },
            onDelete = { update(buildJsonObject { put("remove", options.id) }) },
            onClose = { edit(null) }
        )
    }
}
