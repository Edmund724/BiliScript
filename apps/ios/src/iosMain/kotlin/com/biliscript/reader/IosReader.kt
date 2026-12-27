@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.uikit.LocalUIViewController
import androidx.compose.ui.window.ComposeUIViewController
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import org.jetbrains.skia.Image
import platform.Foundation.*
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIViewController
import platform.UIKit.popoverPresentationController

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
class VideoSession(link: String?) {
    private val scope = MainScope()
    private var video: Video? = null
    private val source = if (link != null) PublicVideo(link) else Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    private val reader = CoreReader(thread, source, ::installAppleBindings)

    // 分享和对话复用同一次解析。只转发时不初始化 Compose 渲染器。
    fun prepare(completion: (String?, String?) -> Unit) {
        scope.launch {
            val clip = try {
                reader.open()
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                completion(null, e.message)
                return@launch
            } catch (_: Exception) {
                completion(null, "无法读取视频，请检查链接或网络后重试。")
                return@launch
            }
            video = clip
            completion(clip.summaryText(clip.tracks.first()), null)
        }
    }

    fun configure(model: ChatModel?) {
        if (source is PublicVideo) source.model = model
    }

    fun stop() {
        if (source is Replay) close() else reader.stop()
    }

    fun close() {
        if (!scope.isActive) return
        scope.cancel()
        reader.stop()
        if (source is PublicVideo) source.close()
        // 先在引擎线程释放 QuickJS，再关闭线程。
        CoroutineScope(Dispatchers.Default).launch {
            try {
                reader.close()
            } finally {
                thread.close()
            }
        }
    }

    fun readerViewController(archive: ReadingArchive?, track: String?): UIViewController = ComposeUIViewController {
        val reading = remember { if (archive == null) null else video?.let { ReadingState(archive, it, track) } }
        val logo = remember { Image.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap() }
        val controller = LocalUIViewController.current
        var sharing by remember { mutableStateOf(false) }
        fun present(item: Any, cleanup: () -> Unit = {}) {
            check(!sharing && controller.presentedViewController == null && controller.view.window != null)
            val sheet = UIActivityViewController(listOf(item), applicationActivities = null)
            sheet.popoverPresentationController?.sourceView = controller.view
            sheet.completionWithItemsHandler = { _, _, _, _ ->
                cleanup()
                sharing = false
            }
            sharing = true
            controller.presentViewController(sheet, animated = true, completion = null)
        }
        val speech = remember { AppleSpeech() }
        val scale = remember {
            val preferences = NSUserDefaults.standardUserDefaults
            val key = "readerFontSizeScale"
            ReadingScale(preferences.integerForKey(key).toInt()) {
                preferences.setInteger(it.toLong(), forKey = key)
                true
            }
        }
        CompositionLocalProvider(LocalSpeech provides speech) {
            Box {
                ReaderApp(reader, FontFamily.Default, logo, video, reading, scale, export = { track, format ->
                    val file = reader.subtitleFile(track, format)
                    val manager = NSFileManager.defaultManager
                    val directory = checkNotNull(manager.temporaryDirectory.URLByAppendingPathComponent(NSUUID().UUIDString))
                    val url = checkNotNull(directory.URLByAppendingPathComponent(file.name))
                    fun remove() { manager.removeItemAtURL(directory, error = null) }
                    try {
                        withContext(Dispatchers.Default) {
                            check(manager.createDirectoryAtURL(directory, false, null, null))
                            val bytes = file.text.encodeToByteArray()
                            val data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
                            check(data.writeToURL(url, atomically = true))
                        }
                        present(url, ::remove)
                    } catch (e: Exception) {
                        remove()
                        throw e
                    }
                }) { text ->
                    if (!sharing && controller.presentedViewController == null && controller.view.window != null) present(text)
                }
                // iOS 27 会把关闭分享面板的点击传给底层，遮住阅读器以免误选字幕。
                if (sharing) {
                    Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.15f))
                        .pointerInput(Unit) { detectTapGestures { } })
                }
            }
        }
    }
}
