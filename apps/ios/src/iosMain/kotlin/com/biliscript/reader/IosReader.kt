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
import kotlinx.coroutines.*
import org.jetbrains.skia.Image
import platform.Foundation.NSProcessInfo
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIViewController
import platform.UIKit.popoverPresentationController

interface TranscriptionArchive : TranscriptionChunks {
    fun readTranscription(clip: String): String?
    fun cacheTranscription(clip: String, data: String)
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
class VideoSession(link: String?) {
    private val scope = MainScope()
    private var video: Video? = null
    private var chunks: TranscriptionChunks? = null
    var canTranscribe = false
        private set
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
    fun prepare(archive: TranscriptionArchive?, completion: (String?, String?) -> Unit) {
        scope.launch {
            val publicVideo = try {
                reader.open()
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                if (!e.asrEligible) {
                    completion(null, e.message)
                    return@launch
                }
                null
            } catch (_: Exception) {
                completion(null, "无法读取视频，请检查链接或网络后重试。")
                return@launch
            }
            val cached = archive?.readTranscription(reader.clipKey)
            val clip = try {
                cached?.let { reader.restoreTranscription(it, publicVideo) } ?: publicVideo
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                publicVideo
            }
            if (clip == null) {
                canTranscribe = true
                chunks = archive
                completion(null, "当前分 P 暂无可用的公开字幕。")
                return@launch
            }
            video = clip
            completion(clip.summaryText(clip.tracks.first()), null)
        }
    }

    fun transcribe(
        service: ChatModel, audio: AudioSource, progress: (String) -> Unit,
        completion: (String?, String?) -> Unit
    ) {
        if (!canTranscribe || source !is PublicVideo || source.transcription != null) {
            completion(null, "当前视频无法转写。")
            return
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            source.transcription = Transcription(service, audio)
            val clip = try {
                reader.transcribe(service, chunks) { message -> launch { progress(message) } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                completion(null, e.message)
                return@launch
            } catch (_: Exception) {
                completion(null, "转写失败，请检查网络和语音模型后重试。")
                return@launch
            } finally {
                audio.close()
                source.transcription = null
            }
            video = clip
            canTranscribe = clip == null
            completion(clip?.let { it.summaryText(it.tracks.first()) }, null)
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
        LaunchedEffect(reading) {
            if (archive is TranscriptionArchive) {
                reader.transcription?.let { archive.cacheTranscription(reader.clipKey, it) }
            }
        }
        val logo = remember { Image.makeFromEncoded(sampleBytes("logo.png")).toComposeImageBitmap() }
        val controller = LocalUIViewController.current
        var sharing by remember { mutableStateOf(false) }
        Box {
            ReaderApp(reader, FontFamily.Default, logo, video, reading) { text ->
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
