package com.biliscript.harmony

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.core.decodeNativeWidgetResult
import com.biliscript.mobile.richmedia.LatexRichMediaRenderer
import com.biliscript.mobile.richmedia.LocalRichMediaRenderer
import com.biliscript.mobile.widgets.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal val harmonyMediaRenderer = LatexRichMediaRenderer(DialogProperties(usePlatformDefaultWidth = false))

@Composable
internal fun HarmonyRichMedia(workerSource: String?, content: @Composable () -> Unit) {
    val widgets = remember(workerSource) { workerSource?.let { HarmonyWidgets(it) } }
    CompositionLocalProvider(
        LocalRichMediaRenderer provides harmonyMediaRenderer,
        LocalWidgetHost provides widgets,
        content = content
    )
}

private class HarmonyWidgets(private val worker: String) : NativeWidgetHost {
    // 同一回答可同时出现多张卡片。串行使用离线 VM，避免挤占流式生成所用的会话。
    private val lock = Mutex()

    override suspend fun parse(kind: NativeWidgetKind, rawSource: String): NativeWidgetResult = lock.withLock {
        withIsolatedJsvm(worker, "BiliScript-Widget") { js ->
            val input = buildJsonObject {
                put("kind", kind.wireName)
                put("source", rawSource)
            }
            decodeNativeWidgetResult(js.evaluateWorkerJson(input,
                "return biliscriptCore.parseNativeWidgetBlock(input.kind, input.source);"))
        }
    }
}
