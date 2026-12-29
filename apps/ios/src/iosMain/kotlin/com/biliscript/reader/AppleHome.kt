package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.LocalElapsedRealtime
import com.biliscript.mobile.home.*
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.SubtitleAccessButton
import com.biliscript.mobile.reader.RetrySubtitlesButton
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.theme.*
import com.biliscript.mobile.widgets.AnkiAction
import platform.Foundation.*

private val homeTags = HomeTags(input = "video-link", open = "chat", error = "video-error", search = "shelf-search")

private fun LibraryItem.shelfItem() = ShelfItem(
    clipKey = clip,
    input = url,
    title = title,
    author = author,
    coverUrl = coverUrl,
    excerpt = preview,
    hasOverview = hasOverview,
    hasChat = conversationTrack != null,
    recent = recent,
    favorite = favorite
)

@Composable
internal fun AppleHome(
    archive: VideoArchive?, sharedLink: String?, flow: VideoFlow, navigation: AppleHomeNavigation,
    general: Lazy<AppleChatSession>?, sendAnki: suspend (ReaderFile, AnkiAction) -> Unit,
    onPaste: () -> String?, onFinish: () -> Unit, onTranscribe: (() -> Unit)?,
    onModels: () -> Unit, onSettings: () -> Unit, account: AppleBiliAccount?, onLogin: () -> Unit
) {
    val focus = LocalFocusManager.current
    var tab by navigation.tab
    var group by rememberSaveable { mutableStateOf(ShelfGroup.RECENT) }
    var input by navigation.input
    var keyword by rememberSaveable { mutableStateOf("") }
    var pasteError by remember { mutableStateOf<String?>(null) }
    var videos by remember { mutableStateOf(emptyList<LibraryItem>()) }
    var failure by remember { mutableStateOf<String?>(null) }
    val preferences = NSUserDefaults.standardUserDefaults
    var bookshelf by remember { mutableStateOf(preferences.objectForKey("homeBookshelfView") == null ||
        preferences.boolForKey("homeBookshelfView")) }
    val task = flow.session?.page?.let { it.chats[it.tracks[it.active].code] }
    val generating = task?.generating == true
    fun syncShelf() {
        videos = archive?.videos.orEmpty()
        failure = archive?.error
    }
    LaunchedEffect(archive, generating, tab) {
        archive?.refresh()
        syncShelf()
    }

    fun open(link: String?, mode: VideoOpenMode = flow.opening) {
        if (flow.loading) return
        focus.clearFocus()
        pasteError = null
        flow.open(link, if (link == null) VideoOpenMode.READER else mode)
    }
    val library = archive?.let {
        LibraryActions(
            onToggleFavorite = { clip -> archive.toggleFavorite(clip); syncShelf() },
            onRemoveRecent = { clip -> archive.hideRecent(clip); syncShelf() },
            onDelete = { clip ->
                flow.forgetVideo(clip)
                archive.deleteVideo(clip)
                syncShelf()
            }
        )
    }
    val shelf = remember(videos) { videos.map(LibraryItem::shelfItem) }
    val access = flow.subtitleAccess
    val subtitleActions: (@Composable () -> Unit)? = if (
        account != null && account.state != AuthAccountState.Refreshing && access != null &&
        (access.showLoginAction || access.retryFetch)
    ) ({
        val button = Modifier.fillMaxWidth().padding(top = BiliScriptSpacing.related)
        if (access.showLoginAction) {
            SubtitleAccessButton(
                access, onOpenAuthLogin = { if (account.paused) account.restore() else onLogin() },
                onRetrySubtitles = flow::retrySubtitles, modifier = button
            )
        } else {
            RetrySubtitlesButton(flow::retrySubtitles, button)
        }
    }) else null
    val preview = flow.preview
    val previewDestination = flow.transcriptionDestination
    val previewAction: (@Composable () -> Unit)? = if (preview != null && previewDestination != null) ({
        val uri = LocalUriHandler.current
        val target = remember(preview.attempt.videoUrl) {
            preview.attempt.videoUrl?.let(navigation.normalizeLink)
        }
        TranscriptionPreview(
            frame = preview,
            destination = previewDestination,
            onOpenVideo = { seconds -> uri.openUri(checkNotNull(target).playbackUrl(seconds)) },
            onStop = flow::cancel
        )
    }) else null
    val homeActions = previewAction ?: subtitleActions
    val warning = if (access?.loginRequired == true && access.loggedIn && !access.offerRecognition) {
        access.emptyMessage
    } else flow.error
    val showOfflineSample = remember {
        val args = NSProcessInfo.processInfo.arguments
        "-OfflineSample" in args || "-ShowOfflineSample" in args
    }
    val companionPage: @Composable () -> Unit = {
        val matches = rememberShelfOverviewMatches(archive, keyword, videos)
        CompanionTabContent(
            videoInput = input,
            openMode = flow.opening,
            onVideoInputChange = {
                input = it
                pasteError = null
                flow.cancel()
            },
            openingSource = if (flow.loading) OpeningSource.INPUT else null,
            errorMessage = pasteError ?: warning,
            onSubmitInput = { open(it) },
            onPasteClipboard = if (archive == null) null else ({
                flow.cancel()
                val link = onPaste()
                pasteError = if (link == null) "剪贴板中未找到 B 站内容，请复制视频链接、视频编号或图文链接后重试。" else null
                if (link != null) {
                    input = link
                    if (flow.opening != VideoOpenMode.READER) open(link)
                }
            }),
            history = if (archive == null) null else shelf,
            coverBitmap = { rememberAppleCoverBitmap(it) },
            historyKeyword = keyword,
            onHistoryKeywordChange = { keyword = it },
            onOpenHistoryItem = { item, _ -> open(item.input) },
            onOpenInReader = if (flow.opening == VideoOpenMode.READER) null else ({
                open(it, mode = VideoOpenMode.READER)
            }),
            isBookshelfView = bookshelf,
            onToggleBookshelfView = {
                bookshelf = it
                preferences.setBool(it, forKey = "homeBookshelfView")
            },
            bottomPadding = LocalBottomOverlayPadding.current,
            readOnly = archive == null,
            libraryActions = library,
            onForward = {
                open(it, mode = if (flow.opening == VideoOpenMode.READER) VideoOpenMode.SHARE else VideoOpenMode.READER)
            },
            onCancel = flow::cancel,
            progress = flow.progress,
            onTranscribe = onTranscribe,
            subtitleActions = homeActions,
            onOpenSample = if (archive == null || !showOfflineSample) null else ({ open(null) }),
            headerActions = {
                if (generating) {
                    TextButton(onClick = { flow.resume() }, modifier = Modifier.testTag("resume-reader")) { Text("返回阅读") }
                }
                BiliTouchIconButton(
                    onClick = onSettings, contentDescription = "设置", modifier = Modifier.testTag("appearance-settings")
                ) { Icon(ReaderIcons.settings, contentDescription = null) }
                BiliTouchIconButton(
                    onClick = onModels, enabled = !flow.loading, contentDescription = "模型",
                    modifier = Modifier.testTag("model-settings")
                ) { Icon(ReaderIcons.autoAwesome, contentDescription = null) }
                if (sharedLink != null) TextButton(onClick = onFinish) { Text("完成") }
            },
            tags = homeTags,
            backHandler = { enabled, close -> AppleBack(enabled, close) },
            matchingOverviewKeys = matches.keys,
            libraryError = failure ?: matches.error,
            group = group,
            onGroupChange = { group = it },
            availableGroups = if (archive == null) emptyList() else ShelfGroup.entries
        )
    }
    val article = flow.article
    if (article != null) {
        val elapsed = LocalElapsedRealtime.current
        AppleArticle(
            article, conversations = { flow.articleConversations(elapsed) },
            onBack = {
                flow.back()
                if (sharedLink != null) onFinish()
            },
            onModels = onModels, sendAnki = sendAnki,
            backHandler = { back -> AppleBack(true, back) },
            coverBitmap = { rememberAppleCoverBitmap(it) }
        )
        return
    }
    if (library == null) {
        companionPage()
        return
    }
    MobileTabShell(tab, onSelectTab = { focus.clearFocus(); tab = it }, liveBackdropSupported = true) { page ->
        when (page) {
            MainTab.COMPANION -> companionPage()
            MainTab.CHAT -> {
                val chats = checkNotNull(general).value.conversations
                val speech = rememberAppleSpeech(allowAutoRead = true)
                Column(Modifier.fillMaxSize()) {
                    (failure ?: warning)?.let {
                        Text(it, Modifier.padding(BiliScriptTheme.pageGutter), color = BiliScriptTheme.colors.danger)
                    }
                    homeActions?.invoke()
                    if (flow.loading) {
                        TextButton(onClick = flow::cancel) { Text(if (flow.progress == null) "取消读取" else "停止转写") }
                    } else if (onTranscribe != null) {
                        BiliPrimaryButton("语音转写", onTranscribe, Modifier.fillMaxWidth())
                    }
                    AppleConversations(
                        archive, flow, general, navigation, page = null, modifier = Modifier.weight(1f)
                    ) {
                        CompositionLocalProvider(LocalSpeech provides speech) {
                            chats.ChatPanel(onModels, sendAnki)
                        }
                    }
                }
            }
            MainTab.ME -> AppleBiliProfile(
                account = checkNotNull(account), navigation = navigation,
                onOpenVideo = { link ->
                    tab = MainTab.COMPANION
                    if (!flow.loading) {
                        input = link
                        open(link)
                    }
                },
                onSettings = onSettings,
                onModels = onModels
            )
        }
    }
}
