package com.biliscript.reader

import androidx.compose.runtime.*
import com.biliscript.mobile.widgets.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject

private val widgetJson = Json {
    classDiscriminator = "kind"
    encodeDefaults = true
    explicitNulls = false
}

internal val LocalWidgetReader = staticCompositionLocalOf<(suspend () -> Reader)?> { null }

// 生成期间会话持有自己的 QuickJS 锁。窗口首个图块按需开启离线 worker，解析和导出共用它。
@Composable
internal fun rememberWidgetReader(
    open: suspend (suspend CoreReader.() -> Unit) -> Unit
): suspend () -> Reader {
    val requested = remember { CompletableDeferred<Unit>() }
    val ready = remember { CompletableDeferred<Reader>() }
    LaunchedEffect(Unit) {
        requested.await()
        try {
            open {
                ready.complete(this)
                awaitCancellation()
            }
        } catch (e: Exception) {
            if (!ready.completeExceptionally(e)) throw e
        }
    }
    return remember {
        suspend {
            requested.complete(Unit)
            ready.await()
        }
    }
}

@Composable
internal fun rememberReaderWidgets(
    reader: Reader, send: (suspend (ReaderFile, AnkiAction) -> Unit)?
): ReaderWidgets {
    val offline = LocalWidgetReader.current
    return remember(reader, offline, send) { ReaderWidgets(offline ?: { reader }, send) }
}

internal class ReaderWidgets(
    private val reader: suspend () -> Reader,
    private val send: (suspend (ReaderFile, AnkiAction) -> Unit)? = null
) : NativeWidgetHost {
    constructor(reader: Reader) : this({ reader })

    override suspend fun parse(kind: NativeWidgetKind, rawSource: String): NativeWidgetResult =
        withContext(Dispatchers.Default) {
            widgetJson.decodeFromString(reader().parseWidgetPayload(kind.wireName, rawSource))
        }

    suspend fun ankiFile(data: NativeCardsData, title: String): ReaderFile = withContext(Dispatchers.Default) {
        reader().ankiFile(widgetJson.encodeToJsonElement(data).jsonObject, title)
    }

    @Composable
    override fun ankiActions(data: NativeCardsData, videoTitle: String): AnkiActions? {
        val sendFile = send ?: return null
        val scope = rememberCoroutineScope()
        var busy by remember(data) { mutableStateOf<AnkiAction?>(null) }
        var notice by remember(data) { mutableStateOf<String?>(null) }
        fun export(action: AnkiAction) {
            if (busy != null) return
            busy = action
            notice = null
            scope.launch {
                try {
                    sendFile(ankiFile(data, videoTitle), action)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    notice = if (action == AnkiAction.SHARE) "无法调起系统分享，请稍后重试。"
                        else "导出 Anki 卡片失败，请检查本机存储后重试。"
                } finally {
                    busy = null
                }
            }
        }
        return AnkiActions(
            busy = busy, notice = notice, error = notice != null,
            share = { export(AnkiAction.SHARE) },
            save = { export(AnkiAction.SAVE) }
        )
    }
}
