package com.biliscript.reader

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
import com.biliscript.mobile.me.MobileProfile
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

private fun conversations(
    videos: Map<String, LibraryItem>, ordinary: Map<String, GeneralChatSummary>
): List<ConversationEntry> {
    val formatter = NSDateFormatter().apply { dateFormat = "M月d日 HH:mm" }
    fun date(seconds: Double) = formatter.stringFromDate(NSDate.dateWithTimeIntervalSince1970(seconds))
    val reading = videos.map { (id, item) ->
        item.updated to ConversationEntry(
            id = id, title = item.title, excerpt = item.preview, contextTitle = item.author,
            updatedLabel = date(item.updated), url = item.url
        )
    }
    val general = ordinary.map { (id, item) ->
        val seconds = item.updatedAtMs / 1000.0
        seconds to ConversationEntry(
            id = id, title = item.title, excerpt = item.excerpt, updatedLabel = date(seconds),
            messageCount = item.messageCount
        )
    }
    return (reading + general).sortedByDescending { it.first }.map { it.second }
}

@Composable
internal fun AppleHome(
    archive: VideoArchive?, sharedLink: String?, flow: VideoFlow,
    general: Lazy<AppleChatSession>?, sendAnki: suspend (ReaderFile, AnkiAction) -> Unit,
    onPaste: () -> String?, onFinish: () -> Unit, onTranscribe: (() -> Unit)?,
    onModels: () -> Unit, onSettings: () -> Unit, account: AppleBiliAccount? = null
) {
    val focus = LocalFocusManager.current
    var tab by rememberSaveable { mutableStateOf(MainTab.COMPANION) }
    var group by rememberSaveable { mutableStateOf(ShelfGroup.RECENT) }
    var input by rememberSaveable { mutableStateOf(sharedLink.orEmpty()) }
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

    fun showShelf(next: ShelfGroup) {
        group = next
        keyword = ""
        tab = MainTab.COMPANION
    }
    fun open(link: String?, track: String? = null) {
        if (flow.loading) return
        focus.clearFocus()
        pasteError = null
        flow.open(link, Destination.READER, track)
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
    val companionPage: @Composable () -> Unit = {
        CompanionTabContent(
            videoInput = input,
            onVideoInputChange = {
                input = it
                pasteError = null
                flow.cancel()
            },
            openingSource = if (flow.loading) OpeningSource.INPUT else null,
            errorMessage = pasteError ?: flow.error,
            onSubmitInput = { open(it) },
            onPasteClipboard = if (archive == null) null else ({
                flow.cancel()
                val link = onPaste()
                pasteError = if (link == null) "剪贴板中未找到 B 站视频，请复制视频链接或编号后重试。" else null
                if (link != null) input = link
            }),
            history = if (archive == null) null else shelf,
            coverBitmap = { rememberAppleCoverBitmap(it) },
            historyKeyword = keyword,
            onHistoryKeywordChange = { keyword = it },
            onOpenHistoryItem = { item, _ -> open(item.input) },
            isBookshelfView = bookshelf,
            onToggleBookshelfView = {
                bookshelf = it
                preferences.setBool(it, forKey = "homeBookshelfView")
            },
            bottomPadding = LocalBottomOverlayPadding.current,
            readOnly = archive == null,
            libraryActions = library,
            onForward = {
                focus.clearFocus()
                pasteError = null
                flow.open(it, Destination.SHARE)
            },
            onCancel = flow::cancel,
            progress = flow.progress,
            onTranscribe = onTranscribe,
            onOpenSample = if (archive == null) null else ({ open(null) }),
            headerActions = {
                if (generating) {
                    TextButton(onClick = flow::resume, modifier = Modifier.testTag("resume-reader")) { Text("返回阅读") }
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
            libraryError = failure,
            group = group,
            onGroupChange = { group = it },
            availableGroups = if (archive == null) emptyList() else ShelfGroup.entries
        )
    }
    if (library == null) {
        companionPage()
        return
    }
    MobileTabShell(tab, onSelectTab = { focus.clearFocus(); tab = it }) { page ->
        when (page) {
            MainTab.COMPANION -> companionPage()
            MainTab.CHAT -> {
                val session = checkNotNull(general).value
                val chats = session.conversations
                val byVideo = remember(videos) {
                    videos.filter { it.conversationTrack != null }.associateBy { "video:" + it.clip }
                }
                val byId = remember(chats.history) { chats.history.associateBy { "chat:" + it.id } }
                val items = remember(byVideo, byId) { conversations(byVideo, byId) }
                val speech = remember { AppleSpeech() }
                Column(Modifier.fillMaxSize()) {
                    val warning = failure ?: flow.error
                    if (warning != null) Text(warning, Modifier.padding(BiliScriptTheme.pageGutter), color = BiliScriptTheme.colors.danger)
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
                        onQueryChange = {
                            conversationQuery = it
                            chats.refresh(it)
                        },
                        onOpenHistory = {
                            archive.refresh()
                            syncShelf()
                            chats.refresh(conversationQuery)
                        },
                        onNew = {
                            focus.clearFocus()
                            chats.newConversation()
                        },
                        onOpen = { item ->
                            focus.clearFocus()
                            byVideo[item.id]?.let { open(it.url, it.conversationTrack) }
                            byId[item.id]?.let { session.open(it.id) }
                        },
                        modifier = Modifier.weight(1f),
                        historyBusy = chats.listing || chats.changing,
                        itemActions = { item ->
                            byVideo[item.id]?.let { ShelfItemActions(it.shelfItem(), library, enabled = !flow.loading) }
                            byId[item.id]?.let { record -> ConversationDeleteButton(item) { session.delete(record.id) } }
                        }
                    ) {
                        CompositionLocalProvider(LocalSpeech provides speech) {
                            chats.ChatPanel(onModels, sendAnki)
                        }
                    }
                }
            }
            MainTab.ME -> if (account != null) {
                AppleBiliProfile(
                    account = account,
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
            } else MobileProfile(
                onOpenSettings = onSettings,
                onOpenModels = onModels,
                onOpenWatchHistory = { showShelf(ShelfGroup.RECENT) },
                onOpenFavorites = { showShelf(ShelfGroup.FAVORITES) }
            )
        }
    }
}
