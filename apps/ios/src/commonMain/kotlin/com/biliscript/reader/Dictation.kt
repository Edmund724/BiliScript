package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import com.biliscript.mobile.chat.ChatDictation
import com.biliscript.mobile.chat.DictationNotice
import com.biliscript.mobile.chat.DictationPlatform
import kotlin.io.encoding.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal val LocalDictation = staticCompositionLocalOf<(@Composable (ConversationState, ReaderSpeech?) -> ChatDictation)?> { null }

@Composable
internal fun ConversationState.dictation(speech: ReaderSpeech?): ChatDictation? =
    if (reader.sample || !reader.configured) null else LocalDictation.current?.invoke(this, speech)

internal class DictationCommands(private val reader: CoreReader, private val snapshot: RecognitionSnapshot) {
    private suspend fun run(
        operation: String, fields: JsonObjectBuilder.() -> Unit
    ): JsonElement {
        val result = Json.parseToJsonElement(reader.evaluateWorker(buildJsonObject {
            put("recognition", snapshot.workerConfig())
            fields()
        }, """
            $INSTALL_RECOGNITION
            try {
                $operation
            } finally { await restoreRecognition(); }
        """))
        if (result is JsonObject) result["error"]?.let { throw DictationNotice(it.jsonPrimitive.content) }
        return result
    }

    suspend fun prepare(consent: String?): DictationPlatform {
        val info = run("""
            const target = await biliscriptCore.prepareDictation();
            return JSON.stringify({...target, confirmed: input.consent === target.key});
        """) { put("consent", consent) }.jsonObject
        val key = info.string("key")
        if (!snapshot.allowsDictation(key)) {
            throw DictationNotice("所选语音转写平台不可用，请检查密钥或在「字幕识别」中重新选择平台。")
        }
        return DictationPlatform(
            key, info.getValue("maxSeconds").jsonPrimitive.int, info.string("notice"),
            info.getValue("confirmed").jsonPrimitive.boolean
        )
    }

    suspend fun confirm(key: String) {
        check(run("return JSON.stringify(await biliscriptCore.confirmDictation(input.key));") {
            put("key", key)
        }.jsonPrimitive.boolean)
    }

    suspend fun transcribe(key: String, consent: String?, pcm: ByteArray): String {
        if (key != consent) throw DictationNotice("请先确认语音输入使用的识别服务。")
        val encoded = withContext(Dispatchers.Default) { Base64.encode(pcm) }
        return run("""
            const allowed = await biliscriptCore.confirmDictation(input.key);
            if (allowed !== true) return JSON.stringify(allowed);
            return JSON.stringify(await biliscriptCore.transcribeDictation(input.key, input.pcm, "", ""));
        """) {
            put("key", key)
            put("pcm", encoded)
        }.jsonPrimitive.content
    }
}
