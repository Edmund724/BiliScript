package com.biliscript.reader

import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.window.ComposeUIViewController
import kotlinx.coroutines.*
import org.jetbrains.skia.Image
import platform.Foundation.NSProcessInfo
import platform.UIKit.UIViewController

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private class AppleSession {
    val logo = Image.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap()
    private val replay = Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    val reader = CoreReader(thread, replay, ::installAppleBindings)

    fun close() {
        reader.stop()
        // 视图销毁时组合的协程域已经取消。先在引擎线程释放 QuickJS，再关闭线程。
        CoroutineScope(Dispatchers.Default).launch {
            try {
                reader.close()
            } finally {
                thread.close()
            }
        }
    }
}

fun readerViewController(): UIViewController = ComposeUIViewController {
    val opened = remember { runCatching { AppleSession() } }
    val session = opened.getOrNull()
    if (session == null) {
        Text("无法载入字幕样本，请重新打包应用资源。\n" + opened.exceptionOrNull()?.message)
    } else {
        DisposableEffect(session) { onDispose { session.close() } }
        ReaderApp(session.reader, FontFamily.Default, session.logo)
    }
}
