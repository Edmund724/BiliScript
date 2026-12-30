package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.*
import com.biliscript.mobile.core.*
import com.biliscript.mobile.settings.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val PREVIEW = "tts-preview"

@Composable
internal fun HarmonySpeechSettings(speech: HarmonySpeech) {
    val scope = rememberCoroutineScope()
    var view by remember(speech) { mutableStateOf<SpeechSettingsSnapshot?>(null) }
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    var saving by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    fun update(edit: JsonObject = buildJsonObject {}, key: String = "") {
        if (saving) return
        saving = true
        notice = ""
        if (edit.isNotEmpty()) speech.stop()
        scope.launch {
            try {
                view = speech.service.configure(edit, key)
                editing = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                notice = (failure as? SpeechNotice)?.notice ?: "无法读写朗读设置，请重试。"
            } finally {
                saving = false
            }
        }
    }
    fun remove(id: String) = update(buildJsonObject { put("remove", id) })
    fun stopPreview() {
        if (speech.active == PREVIEW) speech.stop()
    }
    LaunchedEffect(speech) { update() }
    DisposableEffect(speech) { onDispose { stopPreview() } }
    val snapshot = view
    if (snapshot == null) {
        if (notice.isEmpty()) CircularProgressIndicator() else SpeechSettingsError(notice, { update() })
        return
    }
    val preview = speech.active == PREVIEW
    SpeechPreferences(
        rows = snapshot.providers,
        presets = snapshot.presets,
        active = snapshot.activeId,
        rate = snapshot.rate,
        volume = snapshot.volume,
        playing = preview,
        busy = saving,
        error = notice,
        onRetry = { update() },
        onAdd = { kind -> editing = snapshot.presetsByKind.getValue(kind) },
        onEdit = { editing = snapshot.providerRows[it] },
        onDelete = ::remove,
        onProviderChange = { update(buildJsonObject { put("activeId", it) }) },
        onRateChange = { update(buildJsonObject { put("rate", it) }) },
        onVolumeChange = { update(buildJsonObject { put("volume", it) }) },
        onTogglePreview = { speech.toggle(PREVIEW, SPEECH_PREVIEW_TEXT) }
    ) {
        HarmonySystemVoices(snapshot.systemVoice) { update(buildJsonObject { put("voice", it) }) }
    }
    editing?.let { row ->
        val options = decodeSpeechEditorOptions(row, snapshot.presetFor(row))
        fun edit(form: SpeechForm) = encodeSpeechProviderDraftEdit(options.id, options.kind, form)
        SpeechPlatformEditor(
            options = options,
            initial = decodeSpeechForm(row),
            busy = saving,
            error = notice,
            previewing = preview,
            previewError = "",
            onOpenKeyPage = { url -> scope.launch { HarmonyHostBridge.openUrl(url) } },
            onPreview = { form, key -> speech.start(PREVIEW, SPEECH_PREVIEW_TEXT, edit(form), key) },
            onStopPreview = ::stopPreview,
            onSave = { form, key -> update(edit(form), key) },
            onDelete = { remove(options.id) },
            onClose = { editing = null; notice = "" }
        )
    }
}

@Composable
private fun HarmonySystemVoices(selected: String, change: (String) -> Unit) {
    var voices by remember { mutableStateOf<List<SettingsOption<String>>?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        val result = speechHost("voices", "")
        val list = result.content?.let { parseJsonElementOrNull(it) as? JsonArray }
        notice = result.error
        voices = list.orEmpty().mapNotNull {
            val voice = it as? JsonObject ?: return@mapNotNull null
            val id = voice.optNonBlankString("id") ?: return@mapNotNull null
            SettingsOption(id, voice.optNonBlankString("name") ?: id)
        }
    }
    SystemVoicePicker(
        selected, listOf(SettingsOption("", "系统默认")) + voices.orEmpty(),
        loading = voices == null, notice = notice, onSelect = change
    )
}
