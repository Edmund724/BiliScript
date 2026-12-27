package com.biliscript.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.uikit.LocalUIViewController
import androidx.compose.ui.window.ComposeUIViewController
import kotlinx.coroutines.*
import org.jetbrains.skia.Image
import platform.Foundation.NSProcessInfo
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIViewController
import platform.UIKit.popoverPresentationController

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private class AppleSession(link: String?) {
    val logo = Image.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap()
    private val source = if (link != null) PublicVideo(link) else Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    val reader = CoreReader(thread, source, ::installAppleBindings)

    fun close() {
        reader.stop()
        if (source is PublicVideo) source.close()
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

fun readerViewController(link: String?): UIViewController = ComposeUIViewController {
    val opened = remember { runCatching { AppleSession(link) } }
    val session = opened.getOrNull()
    if (session == null) {
        Text("无法启动阅读器，请重新打包应用资源。\n" + opened.exceptionOrNull()?.message)
    } else {
        DisposableEffect(session) { onDispose { session.close() } }
        val controller = LocalUIViewController.current
        var sharing by remember { mutableStateOf(false) }
        Box {
            ReaderApp(session.reader, FontFamily.Default, session.logo) { text ->
                if (!sharing && controller.presentedViewController == null) {
                    val sheet = UIActivityViewController(listOf(text), applicationActivities = null)
                    sheet.popoverPresentationController?.sourceView = controller.view
                    sheet.completionWithItemsHandler = { _, _, _, _ -> sharing = false }
                    sharing = true
                    controller.presentViewController(sheet, animated = true, completion = null)
                }
            }
            // iOS 27 会把关闭分享面板的点击传给底层，遮住阅读器以免误选字幕。
            if (sharing) {
                Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.15f))
                    .pointerInput(Unit) { detectTapGestures { } })
            }
        }
    }
}
