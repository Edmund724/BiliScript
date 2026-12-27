package com.biliscript.android.ui.settings

import android.content.Context
import android.content.Intent
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.biliscript.android.ReaderHost
import com.biliscript.android.SpeechFailure
import com.biliscript.android.ui.chat.ChatSpeech
import com.biliscript.android.ui.chat.playAudio
import com.biliscript.android.ui.chat.rememberChatSpeech
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SpeechEditorOptions
import com.biliscript.mobile.settings.SpeechForm
import com.biliscript.mobile.settings.SpeechPlatformEditor
import com.biliscript.mobile.settings.SpeechPreferences
import com.biliscript.mobile.settings.SpeechPreset
import com.biliscript.mobile.settings.SpeechProvider
import com.biliscript.mobile.settings.SpeechSettingsError
import com.biliscript.mobile.settings.SystemVoicePicker
import com.biliscript.mobile.theme.rememberBoundTextFieldState
import java.net.URI
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private const val SPEECH_PREVIEW_TEXT = "欢迎使用文摘。这是当前的朗读音色。"

private fun JSONArray.rows() = List(length()) { getJSONObject(it) }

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

private val Voice.isChinese: Boolean
    get() = when (locale.language) {
        "zh", "cmn", "yue", "zho" -> true
        else -> false
    }

private val Voice.needsData: Boolean
    get() = TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED in features.orEmpty()

private fun Voice.description(): String {
    val language = locale.getDisplayName(Locale.SIMPLIFIED_CHINESE).ifBlank { locale.toLanguageTag() }
    val network = if (isNetworkConnectionRequired) "需联网" else "可离线"
    return if (needsData) "$language · 待下载 · $network" else "$language · $network"
}

internal data class SystemVoiceCatalog(
    val options: List<SettingsOption<String>>,
    val notice: String?,
    val installPackage: String?
)

internal fun systemVoiceCatalog(
    voices: Set<Voice>, current: Voice?, chineseSupport: Int, enginePackage: String?
): SystemVoiceCatalog {
    val sorted = voices.sortedWith(compareBy(
        { !it.isChinese }, { it.needsData }, { it.isNetworkConnectionRequired }, { it.name }
    ))
    val options = listOf(SettingsOption("", "跟随系统", current?.description())) +
        sorted.map { SettingsOption(it.name, it.name, it.description()) }
    val chinese = sorted.filter { it.isChinese }
    val missing = chineseSupport == TextToSpeech.LANG_MISSING_DATA ||
        (chinese.isNotEmpty() && chinese.all { it.needsData })
    val notice = when {
        missing -> "中文语音数据不完整，请在系统语音引擎中下载中文语音包。"
        chinese.isEmpty() && chineseSupport == TextToSpeech.LANG_NOT_SUPPORTED ->
            "当前引擎不支持中文，请在系统「文字转语音」设置中切换引擎。"
        else -> null
    }
    return SystemVoiceCatalog(options, notice, enginePackage?.takeIf { missing && it.isNotBlank() })
}

private suspend fun readSystemVoices(context: Context): SystemVoiceCatalog {
    val unavailable = SystemVoiceCatalog(
        emptyList(), "系统语音引擎不可用，请在系统「文字转语音」设置中安装或切换引擎。", null
    )
    val initialized = CompletableDeferred<Int>()
    val engine = runCatching {
        TextToSpeech(context.applicationContext) { initialized.complete(it) }
    }.getOrNull() ?: return unavailable
    try {
        if (initialized.await() != TextToSpeech.SUCCESS) return unavailable
        return withContext(Dispatchers.IO) {
            try {
                systemVoiceCatalog(
                    engine.voices.orEmpty(), engine.voice,
                    engine.isLanguageAvailable(Locale.SIMPLIFIED_CHINESE), engine.defaultEngine
                )
            } catch (_: RuntimeException) {
                unavailable
            }
        }
    } finally {
        engine.shutdown()
    }
}

@Composable
private fun SystemVoices(selected: String, onSelect: (String) -> Unit) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val catalog by produceState<SystemVoiceCatalog?>(null, lifecycle, context) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            value = readSystemVoices(context)
        }
    }
    val options = catalog?.options.orEmpty()
    SystemVoicePicker(
        selected = selected,
        options = options,
        loading = catalog == null,
        notice = catalog?.notice,
        onSelect = onSelect,
        onInstall = catalog?.installPackage?.let { enginePackage ->
            {
                val intent = Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA).setPackage(enginePackage)
                runCatching { context.startActivity(intent) }.onFailure {
                    Toast.makeText(context, "无法打开下载页，请在系统「文字转语音」设置中下载中文语音包。", Toast.LENGTH_LONG).show()
                }
            }
        }
    )
}

@Composable
internal fun SpeechSettingsPanel(host: ReaderHost, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var state by remember(host) { mutableStateOf<JSONObject?>(null) }
    var error by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<JSONObject?>(null) }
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
            SpeechSettingsError(error, onRetry = { update(JSONObject()) }, modifier = modifier)
        }
        return
    }
    val rows = data.getJSONArray("providers").rows()
    val presets = data.getJSONArray("presets").rows()
    fun preset(row: JSONObject) = presets.first { it.getString("kind") == row.getString("kind") }
    val providers = remember(data) {
        rows.map { row ->
            val source = preset(row)
            SpeechProvider(
                id = row.getString("id"),
                kind = row.getString("kind"),
                name = row.getString("name"),
                address = ttsAddress(row, source),
                voice = ttsVoiceLabel(source, row.getString("voice")),
                quota = source.getString("quota"),
                hasKey = row.optBoolean("hasKey")
            )
        }
    }
    SpeechPreferences(
        rows = providers,
        presets = remember(data) {
            presets.map { SpeechPreset(it.getString("kind"), it.getString("name"), it.getString("quota")) }
        },
        active = data.getString("activeId"),
        rate = data.getDouble("rate"),
        volume = data.getDouble("volume"),
        playing = speech.activeMessageId != null,
        busy = busy,
        error = if (editing == null) error else "",
        onRetry = { update(JSONObject()) },
        onAdd = { kind -> editing = presets.first { it.getString("kind") == kind } },
        onEdit = { index -> editing = rows[index] },
        onDelete = { update(JSONObject().put("remove", it)) },
        onProviderChange = { update(JSONObject().put("activeId", it)) },
        onRateChange = { update(JSONObject().put("rate", it)) },
        onVolumeChange = { update(JSONObject().put("volume", it)) },
        onTogglePreview = { speech.toggle("preview", SPEECH_PREVIEW_TEXT) },
        modifier = modifier
    ) {
        SystemVoices(data.getString("voice")) { update(JSONObject().put("voice", it)) }
    }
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
    var form by remember {
        mutableStateOf(
            SpeechForm(
                name = row.getString("name"),
                baseUrl = row.getString("baseUrl"),
                model = row.getString("model"),
                voice = row.getString("voice")
            )
        )
    }
    var key by remember { mutableStateOf("") }
    var previewing by remember { mutableStateOf(false) }
    var previewError by remember { mutableStateOf("") }
    var previewJob by remember { mutableStateOf<Job?>(null) }
    var previewGeneration by remember { mutableStateOf(0) }

    fun stopPreview() {
        previewGeneration += 1
        previewJob?.cancel()
        previewJob = null
        previewing = false
        previewError = ""
    }

    fun buildDraftProvider(): JSONObject = with(form) {
        val draftBaseUrl = if (kind == "gemini" || kind == "mimo") preset.optString("baseUrl") else baseUrl.trim()
        val draftModel = if (kind == "openai") model.trim() else preset.optString("model")
        JSONObject()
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

    val options = remember(row, preset) {
        val voices = if (kind == "openai") emptyList() else {
            val values = preset.getJSONArray("voices")
            List(values.length()) { i ->
                values.getString(i).let { SettingsOption(it, ttsVoiceLabel(preset, it)) }
            }
        }
        SpeechEditorOptions(
            id = id,
            kind = kind,
            quota = preset.getString("quota"),
            voices = voices,
            savedBaseUrl = row.getString("baseUrl").takeIf { row.optBoolean("hasKey") },
            keyUrl = preset.getString("keyUrl")
        )
    }
    SpeechPlatformEditor(
        options = options,
        form = form,
        onFormChange = { form = it },
        secret = rememberBoundTextFieldState(key) { key = it },
        busy = busy,
        error = error,
        previewing = previewing,
        previewError = previewError,
        onOpenKeyPage = { uri.openUri(it) },
        onTogglePreview = ::togglePreview,
        onStopPreview = ::stopPreview,
        onSave = {
            val provider = JSONObject().put("id", id).put("kind", kind).put("name", form.name.trim())
                .put("baseUrl", form.baseUrl.trim()).put("model", form.model.trim()).put("voice", form.voice.trim())
            save(JSONObject().put("provider", provider).put("apiKey", key.trim()))
        },
        onDelete = { save(JSONObject().put("remove", id)) },
        onClose = close
    )
}
