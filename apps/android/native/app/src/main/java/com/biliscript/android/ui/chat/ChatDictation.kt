package com.biliscript.android.ui.chat

import android.Manifest
import android.content.Context
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.ReaderHost
import com.biliscript.android.ui.theme.BiliConfirmDialog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

internal class DictationTarget(
    val host: ReaderHost,
    val conversationId: String,
    val microphone: DictationMicrophone = AndroidMicrophone,
    val currentDraft: () -> ChatComposerDraft?
)

internal data class DictationPlatform(val key: String, val maxSeconds: Int)

internal sealed interface DictationState {
    data object Text : DictationState
    data object Preparing : DictationState
    data class Consent(val platform: DictationPlatform, val notice: String) : DictationState
    data class Permission(val platform: DictationPlatform) : DictationState
    data class Ready(val platform: DictationPlatform) : DictationState
    class Recording(val platform: DictationPlatform) : DictationState {
        val released = CompletableDeferred<Unit>()
        var cancelling by mutableStateOf(false)
        var seconds by mutableIntStateOf(0)
        var levels by mutableStateOf(FloatArray(32))
    }
    data class Review(val platform: DictationPlatform, val pcm: ByteArray, val error: String?) : DictationState
    data object Transcribing : DictationState
}

private class DictationNotice(val text: String) : Exception()

internal fun TextFieldValue.insertSpeech(text: String): TextFieldValue {
    val next = this.text.replaceRange(selection.min, selection.max, text)
    return TextFieldValue(next, TextRange(selection.min + text.length))
}

internal class ChatDictation(
    private val context: Context,
    private val scope: CoroutineScope,
    private val target: DictationTarget,
    private val insert: (TextFieldValue, ChatComposerDraft) -> Unit
) {
    var state by mutableStateOf<DictationState>(DictationState.Text)
        private set
    var warning by mutableStateOf<String?>(null)
    val active get() = state != DictationState.Text
    private var job: Job? = null
    private var original = TextFieldValue()

    fun cancel() {
        job?.cancel()
        job = null
        state = DictationState.Text
        original = TextFieldValue()
        warning = null
    }

    private suspend fun command(method: String, args: JSONArray): Any = withContext(Dispatchers.Default) {
        val result = checkNotNull(JSONTokener(target.host.dispatch(method, args)).nextValue())
        if (result is JSONObject && result.has("error")) throw DictationNotice(result.getString("error"))
        result
    }

    private fun prepare(block: suspend () -> Unit) {
        state = DictationState.Preparing
        job = scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                cancel()
                warning = (e as? DictationNotice)?.text ?: "无法准备语音输入，请检查语音转写设置后重试。"
            }
        }
    }

    fun enter(field: TextFieldValue) {
        if (active) return
        warning = null
        original = field.copy(composition = null)
        prepare {
            val config = command("prepareDictation", JSONArray()) as JSONObject
            val platform = DictationPlatform(config.getString("key"), config.getInt("maxSeconds"))
            if (config.getBoolean("confirmed")) checkPermission(platform)
            else state = DictationState.Consent(platform, config.getString("notice"))
        }
    }

    fun confirm(platform: DictationPlatform) {
        if (state !is DictationState.Consent) return
        prepare {
            check(command("confirmDictation", JSONArray().put(platform.key)) == true)
            checkPermission(platform)
        }
    }

    private fun checkPermission(platform: DictationPlatform) {
        state = if (target.microphone.hasPermission(context)) {
            DictationState.Ready(platform)
        } else DictationState.Permission(platform)
    }

    fun permissionResult(granted: Boolean) {
        val request = state as? DictationState.Permission ?: return
        if (granted) {
            state = DictationState.Ready(request.platform)
        } else {
            cancel()
            warning = "语音输入需要麦克风权限，请在系统设置中允许 BiliScript 使用麦克风后重试。"
        }
    }

    fun press(onStarted: () -> Unit): DictationState.Recording? {
        val ready = state as? DictationState.Ready ?: return null
        ChatSpeech.stopActive()
        val recording = DictationState.Recording(ready.platform)
        state = recording
        job = scope.launch {
            var firstFrame = true
            val speech = try {
                target.microphone.record(context, ready.platform.maxSeconds, recording.released) { seconds, level ->
                    if (firstFrame) {
                        firstFrame = false
                        if (!recording.released.isCompleted && !recording.cancelling) onStarted()
                    }
                    recording.seconds = seconds
                    recording.levels = recording.levels.copyOf().apply {
                        copyInto(this, startIndex = 1)
                        this[lastIndex] = level
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                cancel()
                warning = "录音已取消，请检查麦克风连接和权限，按住说话后再松手。"
                return@launch
            }
            if (speech.atLimit) {
                state = DictationState.Review(ready.platform, speech.pcm, null)
            } else {
                transcribe(ready.platform, speech.pcm)
            }
        }
        return recording
    }

    fun release(recording: DictationState.Recording, discard: Boolean) {
        if (state !== recording) return
        if (discard) {
            job?.cancel()
            state = DictationState.Ready(recording.platform)
        } else recording.released.complete(Unit)
    }

    fun transcribe(platform: DictationPlatform, pcm: ByteArray) {
        if (state !is DictationState.Recording && state !is DictationState.Review) return
        if (target.currentDraft()?.text != original.text) return cancel()
        state = DictationState.Transcribing
        job = scope.launch {
            val text = try {
                val encoded = withContext(Dispatchers.Default) { Base64.encodeToString(pcm, Base64.NO_WRAP) }
                val selection = original.selection
                val before = original.text.take(selection.min).takeLast(2)
                val after = original.text.drop(selection.max).take(2)
                command("transcribeDictation", JSONArray().put(platform.key).put(encoded).put(before).put(after)) as String
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = (e as? DictationNotice)?.text ?: "语音转写失败，请检查网络和平台设置后重试。"
                state = DictationState.Review(platform, pcm, message)
                return@launch
            }
            val draft = target.currentDraft()
            if (draft != null && draft.text == original.text) insert(original.insertSpeech(text), draft)
            cancel()
        }
    }
}

@Composable
internal fun rememberChatDictation(
    target: DictationTarget,
    onInsert: (TextFieldValue, ChatComposerDraft) -> Unit
): ChatDictation {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val insert by rememberUpdatedState(onInsert)
    val voice = remember(target.host, target.conversationId, context) {
        ChatDictation(context, scope, target) { field, draft -> insert(field, draft) }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission(), voice::permissionResult)
    val state = voice.state
    LaunchedEffect(state) {
        if (state is DictationState.Permission) permission.launch(Manifest.permission.RECORD_AUDIO)
    }
    DisposableEffect(voice, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP ||
                (event == Lifecycle.Event.ON_PAUSE && voice.state !is DictationState.Permission)
            ) voice.cancel()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            voice.cancel()
        }
    }
    BackHandler(enabled = voice.active, onBack = voice::cancel)
    if (state is DictationState.Consent) {
        BiliConfirmDialog(
            title = "使用语音输入",
            message = state.notice,
            confirmLabel = "同意并继续",
            onConfirm = { voice.confirm(state.platform) },
            onDismiss = voice::cancel
        )
    }
    return voice
}
