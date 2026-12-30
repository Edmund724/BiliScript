package com.biliscript.android.ui.settings

import android.content.Context
import android.content.Intent
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import android.widget.Toast
import androidx.compose.runtime.Composable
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
import com.biliscript.mobile.core.decodeSpeechEditorOptions
import com.biliscript.mobile.core.decodeSpeechForm
import com.biliscript.mobile.core.decodeSpeechSettings
import com.biliscript.mobile.core.encodeSpeechPreviewProvider
import com.biliscript.mobile.core.encodeSpeechProviderDraftEdit
import com.biliscript.mobile.core.optRawString
import com.biliscript.mobile.core.parseJsonObjectOrNull
import com.biliscript.mobile.settings.SPEECH_PREVIEW_TEXT
import com.biliscript.mobile.settings.SettingsOption
import com.biliscript.mobile.settings.SpeechForm
import com.biliscript.mobile.settings.SpeechPlatformEditor
import com.biliscript.mobile.settings.SpeechPreferences
import com.biliscript.mobile.settings.SpeechSettingsError
import com.biliscript.mobile.settings.SystemVoicePicker
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.json.JSONArray
import org.json.JSONObject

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
    var state by remember(host) { mutableStateOf<JsonObject?>(null) }
    var error by remember { mutableStateOf("") }
    var editing by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    val speech = rememberChatSpeech(host, host = host)
    fun update(edit: JsonObject = buildJsonObject {}) {
        if (busy) return
        busy = true
        error = ""
        if (edit.isNotEmpty()) ChatSpeech.stopActive()
        scope.launch {
            try {
                val raw = host.dispatch("speechSettings", JSONArray().put(JSONObject(edit.toString())))
                val response = parseJsonObjectOrNull(raw) ?: error("语音设置响应无效")
                error = response.optRawString("error").orEmpty()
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
    LaunchedEffect(host) { update() }
    val data = state
    if (data == null) {
        if (error.isNotBlank()) {
            SpeechSettingsError(error, onRetry = { update() }, modifier = modifier)
        }
        return
    }
    val snapshot = remember(data) { decodeSpeechSettings(data) }
    SpeechPreferences(
        rows = snapshot.providers,
        presets = snapshot.presets,
        active = snapshot.activeId,
        rate = snapshot.rate,
        volume = snapshot.volume,
        playing = speech.activeMessageId != null,
        busy = busy,
        error = if (editing == null) error else "",
        onRetry = { update() },
        onAdd = { kind -> editing = snapshot.presetsByKind.getValue(kind) },
        onEdit = { index -> editing = snapshot.providerRows[index] },
        onDelete = { update(buildJsonObject { put("remove", it) }) },
        onProviderChange = { update(buildJsonObject { put("activeId", it) }) },
        onRateChange = { update(buildJsonObject { put("rate", it) }) },
        onVolumeChange = { update(buildJsonObject { put("volume", it) }) },
        onTogglePreview = { speech.toggle("preview", SPEECH_PREVIEW_TEXT) },
        modifier = modifier
    ) {
        SystemVoices(snapshot.systemVoice) { update(buildJsonObject { put("voice", it) }) }
    }
    editing?.let { row ->
        SpeechEditor(
            host = host,
            row = row,
            preset = snapshot.presetFor(row),
            rate = snapshot.rate,
            volume = snapshot.volume,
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
    row: JsonObject,
    preset: JsonObject,
    rate: Double,
    volume: Double,
    busy: Boolean,
    error: String,
    save: (JsonObject) -> Unit,
    close: () -> Unit
) {
    val uri = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val options = remember(row, preset) { decodeSpeechEditorOptions(row, preset) }
    val initial = remember(row) { decodeSpeechForm(row) }
    var previewing by remember { mutableStateOf(false) }
    var previewError by remember { mutableStateOf("") }
    var previewJob by remember { mutableStateOf<Job?>(null) }
    var previewGeneration by remember { mutableStateOf(0) }
    var fetchedVoices by remember(row) { mutableStateOf<List<SettingsOption<String>>>(emptyList()) }
    var voicesLoading by remember(row) { mutableStateOf(false) }
    var voicesNotice by remember(row) { mutableStateOf("") }
    var voicesJob by remember(row) { mutableStateOf<Job?>(null) }

    fun fetchVoices(form: SpeechForm, key: String) {
        if (voicesJob?.isActive == true) return
        val draft = encodeSpeechPreviewProvider(options.id, options.kind, form, preset)
        voicesNotice = ""
        voicesLoading = true
        voicesJob = scope.launch {
            try {
                val list = host.listSpeechVoices(JSONObject(draft.toString()), key)
                val parsed = buildList {
                    for (i in 0 until list.length()) {
                        val obj = list.optJSONObject(i) ?: continue
                        val id = obj.optString("id").trim()
                        if (id.isEmpty()) continue
                        val name = obj.optString("name").trim().ifEmpty { id }
                        val scopeTag = when (obj.optString("scope")) {
                            "private" -> "（私有）"
                            "public" -> "（公开）"
                            else -> ""
                        }
                        add(SettingsOption(id, "$name$scopeTag"))
                    }
                }
                fetchedVoices = parsed
                voicesNotice = if (parsed.isEmpty()) {
                    "未拉取到可用音色，可手动输入 voice_id"
                } else {
                    "已拉取 ${parsed.size} 个音色"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                voicesNotice = (e as? SpeechFailure)?.notice
                    ?: e.message?.takeIf { it.isNotBlank() }
                    ?: "拉取音色失败，请检查密钥与网络。"
            } finally {
                voicesLoading = false
                voicesJob = null
            }
        }
    }

    fun stopPreview() {
        previewGeneration += 1
        previewJob?.cancel()
        previewJob = null
        previewing = false
        previewError = ""
    }

    fun preview(form: SpeechForm, key: String) {
        if (previewJob?.isActive == true) return
        val draft = encodeSpeechPreviewProvider(options.id, options.kind, form, preset)
        previewError = ""
        ChatSpeech.stopActive()
        previewGeneration += 1
        val generation = previewGeneration
        previewing = true
        previewJob = scope.launch {
            try {
                val audio = host.previewSpeechDraft(JSONObject(draft.toString()), key, SPEECH_PREVIEW_TEXT, rate)
                playAudio(audio.bytes, if (audio.speedApplied) 1f else rate.toFloat(), volume.toFloat())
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

    SpeechPlatformEditor(
        options = options,
        initial = initial,
        busy = busy,
        error = error,
        previewing = previewing,
        previewError = previewError,
        onOpenKeyPage = { uri.openUri(it) },
        onPreview = ::preview,
        onStopPreview = ::stopPreview,
        onSave = { form, key ->
            save(encodeSpeechProviderDraftEdit(options.id, options.kind, form, apiKey = key))
        },
        onDelete = { save(buildJsonObject { put("remove", options.id) }) },
        onClose = {
            voicesJob?.cancel()
            close()
        },
        fetchedVoices = fetchedVoices,
        voicesLoading = voicesLoading,
        voicesNotice = voicesNotice,
        onFetchVoices = if (options.kind == "moss") ::fetchVoices else null
    )
}
