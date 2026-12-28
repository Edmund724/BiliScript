package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalUriHandler
import com.biliscript.mobile.core.decodeSpeechEditorOptions
import com.biliscript.mobile.core.decodeSpeechForm
import com.biliscript.mobile.core.decodeSpeechSettings
import com.biliscript.mobile.core.encodeSpeechProviderDraftEdit
import com.biliscript.mobile.settings.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val APPLE_SPEECH_UPLOAD_NOTICE =
    "每次云端朗读（包括自动朗读）前都会请你确认。确认后文字会发送给所选平台，可能产生费用。"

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
    val snapshot = remember(data) { decodeSpeechSettings(data, uploadNotice = APPLE_SPEECH_UPLOAD_NOTICE) }

    SpeechPreferences(
        rows = snapshot.providers,
        presets = snapshot.presets,
        active = snapshot.activeId,
        rate = snapshot.rate,
        volume = snapshot.volume,
        playing = player.active == "preview",
        busy = busy,
        error = if (editing == null) error else "",
        onRetry = { update() },
        onAdd = { edit(snapshot.presetsByKind.getValue(it)) },
        onEdit = { edit(snapshot.providerRows[it]) },
        onDelete = { update(buildJsonObject { put("remove", it) }) },
        onProviderChange = { update(buildJsonObject { put("activeId", it) }) },
        onRateChange = { update(buildJsonObject { put("rate", it) }) },
        onVolumeChange = { update(buildJsonObject { put("volume", it) }) },
        onTogglePreview = { player.toggle("preview", SPEECH_PREVIEW_TEXT) }
    ) {
        systemVoice(snapshot.systemVoice) { update(buildJsonObject { put("voice", it) }) }
    }

    editing?.let { row ->
        val uri = LocalUriHandler.current
        val options = remember(row, snapshot) { decodeSpeechEditorOptions(row, snapshot.presetFor(row)) }
        val initial = remember(row) { decodeSpeechForm(row) }
        fun draft(form: SpeechForm) = encodeSpeechProviderDraftEdit(options.id, options.kind, form)
        SpeechPlatformEditor(
            options = options, initial = initial, busy = busy, error = error,
            previewing = player.active == "draft", previewError = previewError,
            onOpenKeyPage = uri::openUri,
            onPreview = { form, key -> preview(draft(form), key) },
            onStopPreview = player::stop,
            onSave = { form, key -> update(draft(form), key) },
            onDelete = { update(buildJsonObject { put("remove", options.id) }) },
            onClose = { edit(null) }
        )
    }
}
