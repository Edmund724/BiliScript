package com.biliscript.harmony

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.window.Popup
import com.biliscript.mobile.theme.*
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal suspend fun speechHost(op: String, id: String, args: JsonObjectBuilder.() -> Unit = {}): HarmonyHostResult =
    HarmonyHostBridge.invokeHost(buildJsonObject {
        put("action", "speech")
        put("op", op)
        put("id", id)
        args()
    })

internal data class SpeechSegment(
    val rate: Double,
    val volume: Double,
    val text: String = "",
    val voice: String = "",
    val audio: ByteArray? = null,
    val speedApplied: Boolean = false
) {
    suspend fun play(id: String): HarmonyHostResult {
        val file = audio?.let { bytes ->
            val files = HarmonyExportTempFiles(checkNotNull(HarmonyHostBridge.paths.value).cacheDir)
            val suffix = if (bytes.decodeToString(0, 4) == "RIFF") "wav" else "mp3"
            files to files.writeTempFile("speech-$id.$suffix", bytes)
        }
        return try {
            speechHost(if (file == null) "system" else "play", id) {
                put("speed", rate)
                put("volume", volume)
                put("speedApplied", speedApplied)
                if (file == null) {
                    put("text", text)
                    put("voice", voice)
                } else {
                    put("path", file.second)
                }
            }
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) { withTimeoutOrNull(3000) { speechHost("stop", id) } }
            throw cancelled
        } finally {
            if (file != null) file.first.deleteFile(file.second)
        }
    }
}

internal val LocalHarmonySpeech = staticCompositionLocalOf<HarmonySpeech?> { null }

private class TextUpload(val prompt: String) {
    val question = CompletableDeferred<Boolean>()
}

internal class HarmonySpeech(private val scope: CoroutineScope, val service: HarmonySpeechService) {
    private var job: Job? = null
    private var segment by mutableStateOf<String?>(null)
    private var paused by mutableStateOf(false)
    private var confirmation by mutableStateOf<TextUpload?>(null)
    private var error by mutableStateOf<String?>(null)
    var active by mutableStateOf<String?>(null)
        private set

    fun stop() {
        job?.cancel()
        job = null
        active = null
        segment = null
        confirmation = null
        paused = false
        error = null
    }

    private suspend fun confirm(message: String): Boolean {
        val upload = TextUpload(message)
        confirmation = upload
        return try {
            upload.question.await()
        } finally {
            if (confirmation == upload) confirmation = null
        }
    }

    private suspend fun play(part: SpeechSegment) {
        val id = Uuid.random().toString()
        segment = id
        paused = false
        try {
            val result = part.play(id)
            if (result.cancelled) throw CancellationException("朗读已停止")
            if (!result.ok) throw SpeechNotice(result.error ?: "无法播放语音，请检查系统音色或朗读服务。")
        } finally {
            if (segment == id) segment = null
        }
    }

    private fun pauseOrResume(id: String) {
        scope.launch {
            val desired = !paused
            val result = speechHost(if (desired) "pause" else "resume", id)
            if (segment != id) return@launch
            if (result.ok) paused = desired
            else if (!result.cancelled) error = result.error ?: "暂时无法控制朗读，请重试。"
        }
    }

    fun toggle(id: String, text: String) = start(id, text, null, "")

    fun start(id: String, text: String, draft: JsonObject?, key: String) {
        val same = active == id
        val previous = job
        stop()
        if (same || text.isBlank()) return
        active = id
        job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                previous?.join()
                service.speak(text, draft, key, ::confirm, ::play)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = (failure as? SpeechNotice)?.notice ?: "朗读失败，请检查服务地址、密钥和音色后重试。"
            } finally {
                if (job == coroutineContext.job) {
                    active = null
                    job = null
                }
            }
        }
        job?.start()
    }

    @Composable
    fun Controls() {
        confirmation?.let { upload ->
            BiliConfirmDialog(
                title = "确认发送朗读文字", message = upload.prompt, confirmLabel = "发送并朗读",
                onConfirm = { upload.question.complete(true) }, onDismiss = { upload.question.complete(false) },
                confirmModifier = Modifier.testTag("tts_upload_confirm")
            )
        }
        error?.let { message ->
            AlertDialog(
                onDismissRequest = { error = null },
                text = { Text(message) },
                confirmButton = { TextButton(onClick = { error = null }) { Text("关闭") } }
            )
        }
        if (active == null || confirmation != null) return
        Popup(alignment = Alignment.BottomCenter) {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = BiliScriptTheme.colors.elevated,
                modifier = Modifier.padding(BiliScriptSpacing.gutter)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val id = segment
                    if (id == null) {
                        Text("正在准备朗读", modifier = Modifier.padding(horizontal = BiliScriptSpacing.item))
                    } else {
                        TextButton(onClick = { pauseOrResume(id) }) { Text(if (paused) "继续朗读" else "暂停朗读") }
                    }
                    TextButton(onClick = ::stop) { Text("停止朗读") }
                }
            }
        }
    }
}

@Composable
internal fun HarmonySpeechHost(store: HarmonyModelStore?, worker: String?, content: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val speech = remember(store, worker) {
        if (store == null || worker == null) null else HarmonySpeech(scope, HarmonySpeechService(store, worker))
    }
    DisposableEffect(speech) { onDispose { speech?.stop() } }
    CompositionLocalProvider(LocalHarmonySpeech provides speech) {
        content()
        speech?.Controls()
    }
}
