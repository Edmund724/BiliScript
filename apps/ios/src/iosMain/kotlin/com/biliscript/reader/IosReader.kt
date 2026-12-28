@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.safeContentPadding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.ui.Alignment
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.uikit.LocalUIViewController
import androidx.compose.ui.window.ComposeUIViewController
import com.biliscript.mobile.chat.LocalElapsedRealtime
import com.biliscript.mobile.chat.LocalStreamBoundaries
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.LocalCopyText
import com.biliscript.mobile.theme.LocalReadingFont
import com.biliscript.mobile.theme.MobileTheme
import com.biliscript.mobile.widgets.AnkiAction
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.*
import platform.Foundation.*
import platform.UIKit.UIActivityViewController
import platform.UIKit.UIDocumentPickerDelegateProtocol
import platform.UIKit.UIDocumentPickerViewController
import platform.UIKit.UIApplicationDidBecomeActiveNotification
import platform.UIKit.UIViewController
import platform.UIKit.UIPasteboard
import platform.darwin.NSObject
import platform.UIKit.popoverPresentationController

interface VideoEntry {
    fun models(transcription: Boolean): ModelVault
    fun audioSource(): AudioSource
    fun normalizeLink(text: String): String?
    fun finishShare()
}

class LibraryItem(
    val clip: String, val title: String, val author: String, val url: String,
    val recent: Boolean, val favorite: Boolean, val preview: String,
    val conversationTrack: String?, val updated: Double, val hasOverview: Boolean, val coverUrl: String
)

interface VideoArchive : ReadingArchive, TranslationArchive, TranscriptionChunks, GeneralChatArchive {
    fun prepareChatTranscription(clip: String, title: String, author: String, url: String, coverUrl: String): Boolean
    fun readTranscription(clip: String): String?
    fun cacheTranscription(clip: String, data: String)
    val videos: List<LibraryItem>
    val error: String?
    fun refresh()
    fun toggleFavorite(clip: String)
    fun hideRecent(clip: String)
    fun deleteVideo(clip: String)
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
        val scope = rememberCoroutineScope()
        val notices = remember { SnackbarHostState() }
        fun showNotice(message: String) {
            scope.launch { notices.showSnackbar(message) }
        }
        var sharing by remember { mutableStateOf(false) }
        fun present(item: Any, cleanup: () -> Unit = {}) {
            check(!sharing && controller.presentedViewController == null && controller.view.window != null)
            val sheet = UIActivityViewController(listOf(item), applicationActivities = null)
            sheet.popoverPresentationController?.sourceView = controller.view
            sheet.completionWithItemsHandler = { _, completed, _, error ->
                cleanup()
                sharing = false
                if (completed && sharedLink != null) entry.finishShare()
                else if (error != null) showNotice("无法完成系统分享，请稍后重试。")
            }
            sharing = true
            controller.presentViewController(sheet, animated = true, completion = null)
        }
        val share: (String) -> Unit = { text ->
            require(text.isNotBlank())
            present(text)
        }
        fun deliver(url: NSURL, cleanup: () -> Unit, save: Boolean) {
            if (!save) return present(url, cleanup)
            check(!sharing && controller.presentedViewController == null && controller.view.window != null)
            documents.save(controller, url) {
                cleanup()
                sharing = false
            }
            sharing = true
        }
        suspend fun writeDocument(file: ReaderFile, save: Boolean) {
            shareFile(file) { url, cleanup -> deliver(url, cleanup, save) }
        }
        suspend fun writeCard(name: String, bytes: ByteArray, action: QuoteCardAction) {
            shareFile(name, { bytes }) { url, cleanup -> deliver(url, cleanup, action == QuoteCardAction.SAVE_AS) }
        }
        val sendAnki: suspend (ReaderFile, AnkiAction) -> Unit = { file, action ->
            writeDocument(file, action == AnkiAction.SAVE)
        }
        val account = remember(archive) { archive?.let { AppleBiliAccount() } }
        val flow = remember(account) {
            VideoFlow(entry, archive, scope, account, copySummary = { text ->
                UIPasteboard.generalPasteboard.string = text
                showNotice("已复制字幕和总结要求")
            }, share = share)
        }
        val offline = remember { "-OfflineSample" in NSProcessInfo.processInfo.arguments }
        val offlineChat = remember { offline && "-GeneralChat" in NSProcessInfo.processInfo.arguments }
        val elapsed = LocalElapsedRealtime.current
        val general = remember(archive) {
            archive?.let { lazy { AppleChatSession(entry, it, scope, elapsed, offlineChat, account, flow::chatTranscript) } }
        }
        fun activeChat() = general?.takeIf { it.isInitialized() }?.value
        fun refreshModels() {
            flow.refreshModel()
            activeChat()?.refreshModel()
        }
        DisposableEffect(flow, general) {
            onDispose {
                flow.close()
                activeChat()?.close()
                account?.close()
            }
        }
        LaunchedEffect(flow) {
            if (offline && !offlineChat) flow.open(null, VideoOpenMode.READER)
            else if (sharedLink != null) flow.open(sharedLink, destination = null)
        }
        var onboarding by remember {
            mutableStateOf(archive != null && !offline && sharedLink == null && !onboardingCompleted())
        }
        var settings by remember { mutableStateOf(false) }
        var login by remember { mutableStateOf(false) }
        var modelPurpose by remember { mutableStateOf<ModelPurpose?>(null) }
        var revision by remember { mutableIntStateOf(0) }
        DisposableEffect(flow) {
            val notifications = NSNotificationCenter.defaultCenter
            val observer = notifications.addObserverForName(
                UIApplicationDidBecomeActiveNotification, null, NSOperationQueue.mainQueue
            ) {
                if (modelPurpose == null) {
                    refreshModels()
                    revision++
                }
            }
            onDispose { notifications.removeObserver(observer) }
        }
        val pageActive = !settings && !login && modelPurpose == null && !sharing && !flow.switch.confirming
        val navigation = rememberAppleNavigation(
            entry, archive, flow, general, sharedLink, ready = !onboarding && pageActive
        ) { notices.showSnackbar(it) }
        val choices = remember(entry, flow, general) { AppleChatChoices(entry.models(false), ::refreshModels) }
        val subtitles = remember(entry, archive, revision) {
            if (archive == null) SubtitlePreferences() else appleSubtitlePreferences(entry.models(false).readModels())
        }
        AppleWindow(entry, mainApp = archive != null, choices, subtitles, ::writeCard, notice = ::showNotice) {
            val session = flow.session
            val page = session?.page
            val readerState = key(session) { rememberSaveableStateHolder() }
            val homeState = rememberSaveableStateHolder()
            if (onboarding) {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    AppleOnboarding(entry, checkNotNull(account), revision, onModels = { modelPurpose = ModelPurpose.CHAT }) {
                        flow.refreshModel()
                        onboarding = false
                    }
                }
            } else if (flow.reading && session != null && page != null) {
                readerState.SaveableStateProvider("reader") {
                    AppleBack(pageActive && (!offline || offlineChat), flow::back)
                    val uri = LocalUriHandler.current
                    val original = remember(page) { page.reading?.let { entry.normalizeLink(page.video.url) } }
                    val readerPage: @Composable () -> Unit = {
                        ReaderApp(
                            reader = session.reader,
                            mode = appearance.mode,
                            palette = appearance.palette,
                            scale = appearance.scale,
                            readingFont = AppleReadingFont.activeFamily,
                            speech = rememberAppleSpeech(allowAutoRead = archive != null),
                            boundaries = ::appleStreamBoundaries,
                            copy = { UIPasteboard.generalPasteboard.string = it },
                            retained = page,
                            onBack = if (offline && !offlineChat) null else flow::back,
                            onOpenVideo = original?.let { url -> { seconds -> uri.openUri(url.playbackUrl(seconds)) } },
                            onSelectPage = if (page.reading != null) flow::selectPage else null,
                            onModels = { modelPurpose = ModelPurpose.CHAT },
                            sendAnki = sendAnki,
                            export = SubtitleExport(session.reader::subtitleFile, ::writeDocument),
                            share = share
                        )
                    }
                    if (archive == null || general == null || (offline && !offlineChat)) {
                        readerPage()
                    } else {
                        BoxWithConstraints {
                            MobileTheme(appearance.mode, appearance.palette, maxWidth, appearance.scale.percent) {
                                CompositionLocalProvider(LocalApplePageActive provides pageActive) {
                                    AppleConversations(archive, flow, general, navigation, page, content = readerPage)
                                }
                            }
                        }
                    }
                }
            } else {
                homeState.SaveableStateProvider("home") {
                    SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                        CompositionLocalProvider(
                            LocalApplePageActive provides pageActive,
                            LocalStreamBoundaries provides ::appleStreamBoundaries,
                            LocalCopyText provides { { _, text ->
                                runCatching { UIPasteboard.generalPasteboard.string = text }.isSuccess
                            } },
                            LocalReadingFont provides { AppleReadingFont.activeFamily }
                        ) {
                            AppleHome(
                                archive = archive, sharedLink = sharedLink, flow = flow, account = account,
                                navigation = navigation, general = general, sendAnki = sendAnki,
                                onPaste = { UIPasteboard.generalPasteboard.string?.let(entry::normalizeLink) },
                                onSettings = { settings = true }, onLogin = { login = true },
                                onTranscribe = if (flow.canTranscribe) ({ modelPurpose = ModelPurpose.TRANSCRIBE }) else null,
                                onFinish = entry::finishShare, onModels = { modelPurpose = ModelPurpose.CHAT }
                            )
                        }
                    }
                }
            }
            if (login) {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    AppleBiliLogin(checkNotNull(account)) { login = false }
                }
            }
            if (settings) {
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    AppleSettings(
                        entry, appearance, archive, revision, transcribing = flow.loading || flow.progress != null,
                        onChanged = { refreshModels(); revision++ }, writeDocument = ::writeDocument,
                        onClose = { settings = false }
                    )
                }
            }
            modelPurpose?.let { purpose ->
                SampleTheme(appearance.mode, appearance.palette, appearance.scale.percent) {
                    ModelSettings(entry.models(purpose.transcription), purpose, onSaved = { service ->
                        modelPurpose = null
                        revision++
                        when (purpose) {
                            ModelPurpose.CHAT -> refreshModels()
                            ModelPurpose.TRANSCRIBE -> if (service != null) flow.transcribe(service)
                        }
                    }, onClose = {
                        modelPurpose = null
                        refreshModels()
                        revision++
                    })
                }
            }
            // 窗口级确认只提供主题，不覆盖下面的页面画布。
            BoxWithConstraints {
                MobileTheme(appearance.mode, appearance.palette, maxWidth, appearance.scale.percent) {
                    flow.switch.Dialog()
                    AppleSpeechDialogs()
                }
            }
            SnackbarHost(notices, Modifier.align(Alignment.BottomCenter).safeContentPadding())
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
    require(file.text.isNotBlank())
    shareFile(file.name, { file.text.encodeToByteArray() }, present)
}

private suspend fun shareFile(name: String, content: () -> ByteArray, present: (NSURL, () -> Unit) -> Unit) {
    require(name.isNotBlank() && name != "." && name != ".." && '/' !in name && '\\' !in name)
    val manager = NSFileManager.defaultManager
    val directory = checkNotNull(manager.temporaryDirectory.URLByAppendingPathComponent(NSUUID().UUIDString))
    val url = checkNotNull(directory.URLByAppendingPathComponent(name))
    fun remove() { manager.removeItemAtURL(directory, error = null) }
    try {
        withContext(Dispatchers.Default) {
            check(manager.createDirectoryAtURL(directory, false, null, null))
            val bytes = content()
            require(bytes.isNotEmpty())
            val data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
            check(data.writeToURL(url, atomically = true))
        }
        present(url, ::remove)
    } catch (e: Exception) {
        remove()
        throw e
    }
}
