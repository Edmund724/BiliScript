package com.biliscript.reader

import com.biliscript.mobile.settings.VideoOpenMode
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.home.*
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.reader.SubtitleAccessButton
import com.biliscript.mobile.reader.RetrySubtitlesButton
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.navigation.MobileTabShell
import com.biliscript.mobile.theme.*
import com.biliscript.mobile.widgets.AnkiAction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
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

private fun conversations(
    videos: Map<String, LibraryItem>, threads: Map<String, VideoConversation>,
    ordinary: Map<String, GeneralChatSummary>
): List<ConversationEntry> {
    val formatter = NSDateFormatter().apply { dateFormat = "M月d日 HH:mm" }
    fun date(seconds: Double) = formatter.stringFromDate(NSDate.dateWithTimeIntervalSince1970(seconds))
    val reading = threads.mapNotNull { (id, thread) ->
        val item = videos[thread.clip] ?: return@mapNotNull null
        thread.updated to ConversationEntry(
            id = id, title = item.title, excerpt = thread.preview,
            contextTitle = listOf(item.author, thread.track).filter(String::isNotBlank).joinToString(" · "),
            updatedLabel = date(thread.updated), url = item.url, messageCount = thread.messageCount,
            matchedQuery = thread.matchedQuery
        )
    }
    val general = ordinary.map { (id, item) ->
        val seconds = item.updatedAtMs / 1000.0
        seconds to ConversationEntry(
            id = id, title = item.title, excerpt = item.excerpt, updatedLabel = date(seconds),
            messageCount = item.messageCount, matchedQuery = item.matchedQuery
        )
    }
    return (reading + general).sortedByDescending { it.first }.map { it.second }
}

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
    var conversationQuery by rememberSaveable { mutableStateOf("") }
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
    LaunchedEffect(archive, generating) {
        archive?.refresh()
        syncShelf()
    }

    fun open(link: String?, track: String? = null, mode: VideoOpenMode = flow.opening) {
        if (flow.loading) return
        focus.clearFocus()
        pasteError = null
        val destination = if (link == null || track != null) VideoOpenMode.READER else mode
        flow.open(link, destination, track)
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
    val warning = if (access?.loginRequired == true && access.loggedIn && !access.offerRecognition) {
        access.emptyMessage
    } else flow.error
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
                pasteError = if (link == null) "剪贴板中未找到 B 站视频，请复制视频链接或编号后重试。" else null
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
            subtitleActions = subtitleActions,
            onOpenSample = if (archive == null) null else ({ open(null) }),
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
    if (library == null) {
        companionPage()
        return
    }
    MobileTabShell(tab, onSelectTab = { focus.clearFocus(); tab = it }, liveBackdropSupported = true) { page ->
        when (page) {
            MainTab.COMPANION -> companionPage()
            MainTab.CHAT -> {
                val session = checkNotNull(general).value
                val chats = session.conversations
                val clips = remember(videos) { videos.associateBy { it.clip } }
                var historyRevision by remember { mutableIntStateOf(0) }
                val query = conversationQuery.trim()
                var byVideo by remember(historyRevision, query) { mutableStateOf(emptyMap<String, VideoConversation>()) }
                var loadingHistory by remember(historyRevision, query) { mutableStateOf(historyRevision > 0) }
                var historyError by remember(historyRevision, query) { mutableStateOf<String?>(null) }
                LaunchedEffect(historyRevision, query) {
                    if (historyRevision == 0) return@LaunchedEffect
                    if (query.isNotEmpty()) delay(200)
                    chats.refresh(query)
                    val storage = archive as? VideoConversationArchive
                    val rows = try {
                        when {
                            storage == null -> null
                            query.isEmpty() -> withContext(Dispatchers.Default) { storage.listVideoConversations() }
                            else -> appleConfiguration { videoConversations(storage, query) }
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        null
                    }
                    if (rows == null) historyError = "无法读取视频对话，请重新打开历史记录。"
                    byVideo = rows.orEmpty().associateBy { it.id }
                    loadingHistory = false
                }
                val byId = remember(chats.history, query) {
                    chats.history.filter { it.matchedQuery.orEmpty() == query }.associateBy { "chat:" + it.id }
                }
                val items = remember(clips, byVideo, byId) { conversations(clips, byVideo, byId) }
                val speech = rememberAppleSpeech(allowAutoRead = true)
                Column(Modifier.fillMaxSize()) {
                    (historyError ?: failure ?: warning)?.let {
                        Text(it, Modifier.padding(BiliScriptTheme.pageGutter), color = BiliScriptTheme.colors.danger)
                    }
                    subtitleActions?.invoke()
                    if (flow.loading) {
                        TextButton(onClick = flow::cancel) { Text(if (flow.progress == null) "取消读取" else "停止转写") }
                    } else if (onTranscribe != null) {
                        BiliPrimaryButton("语音转写", onTranscribe, Modifier.fillMaxWidth())
                    }
                    GeneralChatWorkspace(
                        title = chats.current.turns.firstOrNull()?.question.orEmpty(),
                        items = items,
                        currentId = "chat:" + chats.current.id,
                        query = conversationQuery,
                        onQueryChange = { conversationQuery = it },
                        onOpenHistory = {
                            archive.refresh()
                            syncShelf()
                            historyRevision++
                        },
                        onNew = {
                            focus.clearFocus()
                            chats.newConversation()
                        },
                        onOpen = { item ->
                            focus.clearFocus()
                            byVideo[item.id]?.let { thread -> clips[thread.clip]?.let { open(it.url, thread.track) } }
                            byId[item.id]?.let { session.open(it.id) }
                        },
                        modifier = Modifier.weight(1f),
                        handleBack = { enabled, close -> AppleBack(enabled, close) },
                        historyBusy = chats.listing || chats.changing || loadingHistory || flow.deleting,
                        itemActions = { item ->
                            byVideo[item.id]?.let { record ->
                                ConversationDeleteButton(item) {
                                    flow.deleteConversation(record) {
                                        syncShelf()
                                        historyRevision++
                                    }
                                }
                            }
                            byId[item.id]?.let { record -> ConversationDeleteButton(item) { session.delete(record.id) } }
                        }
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
