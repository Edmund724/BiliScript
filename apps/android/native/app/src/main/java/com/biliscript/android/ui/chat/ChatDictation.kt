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
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.ReaderHost
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationHost
import com.biliscript.mobile.chat.DictationNotice
import com.biliscript.mobile.chat.DictationPlatform
import com.biliscript.mobile.chat.DictationState
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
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

private class AndroidDictationHost(
    private val context: Context,
    private val target: DictationTarget
) : DictationHost {
    private suspend fun command(method: String, args: JSONArray): Any = withContext(Dispatchers.Default) {
        val result = checkNotNull(JSONTokener(target.host.dispatch(method, args)).nextValue())
        if (result is JSONObject && result.has("error")) throw DictationNotice(result.getString("error"))
        result
    }

    override suspend fun prepare(): DictationPlatform {
        val config = command("prepareDictation", JSONArray()) as JSONObject
        return DictationPlatform(
            config.getString("key"), config.getInt("maxSeconds"),
            config.getString("notice"), config.getBoolean("confirmed")
        )
    }

    override suspend fun confirm(key: String) {
        check(command("confirmDictation", JSONArray().put(key)) == true)
    }

    override fun hasPermission() = target.microphone.hasPermission(context)

    override suspend fun record(
        maxSeconds: Int, released: Deferred<Unit>, onFrame: (Int, Float) -> Unit
    ): RecordedSpeech {
        ChatSpeech.stopActive()
        return target.microphone.record(context, maxSeconds, released, onFrame)
    }

    override suspend fun transcribe(key: String, pcm: ByteArray): String {
        val encoded = withContext(Dispatchers.Default) { Base64.encodeToString(pcm, Base64.NO_WRAP) }
        return command("transcribeDictation", JSONArray().put(key).put(encoded).put("").put("")) as String
    }
}

@Composable
internal fun rememberChatDictation(
    target: DictationTarget,
    onInsert: (ChatComposerDraft) -> Unit
): ChatDictation {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val insert by rememberUpdatedState(onInsert)
    val voice = remember(target.host, target.conversationId, context) {
        ChatDictation(scope, AndroidDictationHost(context, target), { target.currentDraft()?.text }) { text ->
            target.currentDraft()?.let { insert(it.copy(text = text)) }
        }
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
    BackHandler(enabled = voice.active && !voice.byTap, onBack = voice::cancel)
    return voice
}
