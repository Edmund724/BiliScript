@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.uikit.LocalUIViewController
import androidx.compose.ui.window.ComposeUIViewController
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.widgets.AnkiAction
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import platform.Foundation.*
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIDocumentPickerDelegateProtocol
import platform.UIKit.UIDocumentPickerViewController
import platform.UIKit.UIViewController
import platform.UIKit.UIPasteboard
import platform.darwin.NSObject
import platform.UIKit.popoverPresentationController

interface VideoEntry : ModelVault {
    fun normalizeLink(text: String): String?
    fun finishShare()
}

class LibraryItem(
    val clip: String, val title: String, val author: String, val url: String,
    val recent: Boolean, val favorite: Boolean, val preview: String,
    val conversationTrack: String?, val updated: Double
)

interface VideoArchive : ReadingArchive {
    val videos: List<LibraryItem>
    val error: String?
    fun refresh()
    fun toggleFavorite(clip: String)
    fun hideRecent(clip: String)
    fun deleteVideo(clip: String)
}

@OptIn(DelicateCoroutinesApi::class, ExperimentalCoroutinesApi::class)
private class VideoSession(val link: String?) {
    val source = if (link != null) PublicVideo(link) else Replay(
        asset = { sampleBytes(it).decodeToString(throwOnInvalidSequence = true) },
        nextFrame = if ("-PauseFirstReply" in NSProcessInfo.processInfo.arguments) {
            pauseAfterFirstEvent()
        } else {
            { delay(45) }
        }
    )
    private val thread = newSingleThreadContext("BiliScript-QuickJS")
    val reader = CoreReader(thread, source, ::installAppleBindings)
    var video: Video? = null

    fun configure(model: ChatModel?) {
        if (source !is PublicVideo || source.model === model || model?.matches(source.model) == true) return
        reader.stop()
        source.model = model
    }

    fun close() {
        reader.stop()
        if (source is PublicVideo) source.close()
        // 在引擎线程释放 QuickJS 后才可关闭线程。
        CoroutineScope(Dispatchers.Default).launch {
            try {
                reader.close()
            } finally {
                thread.close()
            }
        }
    }
}

private enum class Destination { READER, SHARE }

private class VideoFlow(
    private val entry: VideoEntry,
    private val scope: CoroutineScope,
    private val share: (String) -> Unit
) {
    var session by mutableStateOf<VideoSession?>(null)
        private set
    var reading by mutableStateOf(false)
        private set
    var loading by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var requestedTrack: String? = null
        private set
    private var request: Job? = null

    fun open(input: String?, destination: Destination, track: String? = null) {
        if (loading) return
        val link = input?.let(entry::normalizeLink)
        if (input != null && link == null) {
            error = "请粘贴有效的 B 站视频链接或视频编号。"
            return
        }
        if (session?.link != link) close()
        val current = session ?: VideoSession(link).also { session = it }
        if (current.source is PublicVideo) current.configure(entry.readModels()?.current)
        requestedTrack = track
        error = null
        loading = true
        request = scope.launch {
            try {
                val clip = current.video ?: current.reader.open().also { current.video = it }
                if (session !== current) return@launch
                when (destination) {
                    Destination.READER -> reading = true
                    Destination.SHARE -> share(clip.summaryText(clip.tracks.first()))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SubtitleUnavailable) {
                error = e.message
            } catch (_: Exception) {
                error = "无法读取视频，请检查链接和网络后重试。"
            } finally {
                if (session === current) loading = false
            }
        }
    }

    fun close() {
        request?.cancel()
        request = null
        session?.close()
        session = null
        reading = false
        loading = false
        error = null
    }
}

fun readerViewController(entry: VideoEntry, archive: VideoArchive?, sharedLink: String?): UIViewController =
    ComposeUIViewController {
        val controller = LocalUIViewController.current
        val documents = remember { DocumentExporter() }
        val appearance = remember { AppleAppearance() }
        val interfaceStyle = appearance.interfaceStyle
        SideEffect {
            if (controller.overrideUserInterfaceStyle != interfaceStyle) controller.overrideUserInterfaceStyle = interfaceStyle
        }
        var sharing by remember { mutableStateOf(false) }
        fun present(item: Any, cleanup: () -> Unit = {}) {
            check(!sharing && controller.presentedViewController == null && controller.view.window != null)
            val sheet = UIActivityViewController(listOf(item), applicationActivities = null)
            sheet.popoverPresentationController?.sourceView = controller.view
            sheet.completionWithItemsHandler = { _, completed, _, _ ->
                cleanup()
                sharing = false
                if (completed && sharedLink != null) entry.finishShare()
            }
            sharing = true
            controller.presentViewController(sheet, animated = true, completion = null)
        }
        val share: (String) -> Unit = { text ->
            if (!sharing && controller.presentedViewController == null && controller.view.window != null) present(text)
        }
        val scope = rememberCoroutineScope()
        val flow = remember { VideoFlow(entry, scope, share) }
        DisposableEffect(flow) { onDispose { flow.close() } }
        val offline = remember { "-OfflineSample" in NSProcessInfo.processInfo.arguments }
        LaunchedEffect(flow) {
            if (offline) flow.open(null, Destination.READER)
        }
        var settings by remember { mutableStateOf(false) }
        var appearanceSettings by remember { mutableStateOf(false) }
        Box {
            val session = flow.session
            val clip = session?.video
            if (flow.reading && session != null && clip != null) {
                val reading = remember(session) {
                    if (archive == null || session.reader.sample) null
                    else ReadingState(archive, clip, flow.requestedTrack)
                }
                ReaderApp(
                    reader = session.reader,
                    mode = appearance.mode,
                    palette = appearance.palette,
                    scale = appearance.scale,
                    speech = remember(session) { AppleSpeech() },
                    copy = { UIPasteboard.generalPasteboard.string = it },
                    prepared = clip,
                    reading = reading,
                    onBack = if (offline) null else flow::close,
                    onModels = { settings = true },
                    sendAnki = { file, action ->
                        shareFile(file) { url, cleanup ->
                            if (action == AnkiAction.SHARE) present(url, cleanup) else {
                                check(!sharing && controller.presentedViewController == null && controller.view.window != null)
                                documents.save(controller, url) {
                                    cleanup()
                                    sharing = false
                                }
                                sharing = true
                            }
                        }
                    },
                    export = { track, format ->
                        shareFile(session.reader.subtitleFile(track, format), ::present)
                    },
                    share = share
                )
            } else {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    AppleHome(
                        archive = archive, sharedLink = sharedLink,
                        onAppearance = { appearanceSettings = true },
                        loading = flow.loading, error = flow.error,
                        onRead = { link, track -> flow.open(link, Destination.READER, track) },
                        onShare = { flow.open(it, Destination.SHARE) },
                        onCancel = flow::close, onFinish = entry::finishShare, onModels = { settings = true }
                    )
                }
            }
            if (appearanceSettings) {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    appearance.Settings { appearanceSettings = false }
                }
            }
            if (settings) {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    ModelSettings(entry, onSaved = {
                        session?.configure(it)
                        settings = false
                    }, onClose = { settings = false })
                }
            }
            // 拦截分享面板关闭时透传到阅读器的点击。
            if (sharing) {
                Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.15f))
                    .pointerInput(Unit) { detectTapGestures { } })
            }
        }
    }

private class DocumentExporter : NSObject(), UIDocumentPickerDelegateProtocol {
    private var finish: (() -> Unit)? = null

    fun save(host: UIViewController, url: NSURL, cleanup: () -> Unit) {
        val picker = UIDocumentPickerViewController(forExportingURLs = listOf(url), asCopy = true)
        finish = cleanup
        picker.delegate = this
        host.presentViewController(picker, animated = true, completion = null)
    }

    override fun documentPicker(controller: UIDocumentPickerViewController, didPickDocumentsAtURLs: List<*>) = complete()
    override fun documentPickerWasCancelled(controller: UIDocumentPickerViewController) = complete()

    private fun complete() {
        finish?.invoke()
        finish = null
    }
}

private suspend fun shareFile(file: ReaderFile, present: (NSURL, () -> Unit) -> Unit) {
    require(file.text.isNotBlank() && file.name.isNotBlank() && '/' !in file.name && '\\' !in file.name)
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
}
