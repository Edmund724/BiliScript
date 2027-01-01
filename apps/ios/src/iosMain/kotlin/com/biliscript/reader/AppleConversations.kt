package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.chat.GeneralSegmentMessage
import com.biliscript.mobile.chat.generalSegmentEntries
import com.biliscript.mobile.chat.rememberConversationDrawerState
import com.biliscript.mobile.chat.rememberConversationSearch
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.reader.LibraryItem
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import platform.Foundation.*

private fun conversations(
    videos: Map<String, LibraryItem>, threads: Map<String, VideoConversation>
): List<ConversationEntry> {
    val formatter = NSDateFormatter().apply { dateFormat = "M月d日 HH:mm" }
    fun date(seconds: Double) = formatter.stringFromDate(NSDate.dateWithTimeIntervalSince1970(seconds))
    return threads.mapNotNull { (id, thread) ->
        val item = videos[thread.clip] ?: return@mapNotNull null
        ConversationEntry(
            id = id, title = item.title, excerpt = thread.preview,
            contextTitle = listOf(item.author, VideoTopic.fromStorage(thread.clip, thread.track).track).filter(String::isNotBlank).joinToString(" · "),
            updatedAtMs = (thread.updated * 1000).toLong(), updatedLabel = date(thread.updated),
            url = item.url, messageCount = thread.messageCount,
            videoKey = thread.clip, matchedQuery = thread.matchedQuery
        )
    }
}

@Composable
internal fun AppleConversations(
    archive: VideoArchive, flow: VideoFlow, general: Lazy<AppleChatSession>, navigation: AppleHomeNavigation,
    page: ReaderSessionState?, modifier: Modifier = Modifier, content: @Composable () -> Unit
) {
    val focus = LocalFocusManager.current
    var revision by remember { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    val keyword = query.trim()
    val videoKey = page?.video?.clipKey
    val drawer = rememberConversationDrawerState()
    val chats = if (page == null || drawer.open) general.value.conversations else null
    val date = remember { NSDateFormatter().apply { dateFormat = "yyyy-MM-dd" } }
    fun localDate(ms: Long) = date.stringFromDate(NSDate.dateWithTimeIntervalSince1970(ms / 1000.0))
    val segments by remember(chats) { derivedStateOf { chats?.entries(drawer.open, ::localDate).orEmpty() } }
    LaunchedEffect(chats, revision, keyword) {
        if (revision > 0) chats?.refresh(keyword)
    }
    var clips by remember { mutableStateOf(emptyMap<String, LibraryItem>()) }
    val results = if (revision == 0) null else rememberConversationSearch(
        archive, revision, keyword, null
    ) { term, _ ->
        val storage = archive as? VideoConversationArchive ?: return@rememberConversationSearch null
        if (term.isEmpty()) withContext(Dispatchers.Default) { storage.conversationRows() }
        else appleConfiguration { videoConversations(storage, term) }
    }
    val problem = if (results?.failed == true) "无法读取视频对话，请重新打开历史记录。" else null
    val activePage = flow.session?.page
    val byVideo by remember(results, activePage, keyword, revision) {
        derivedStateOf {
            val rows = results?.items.orEmpty().associateBy { it.id }.toMutableMap()
            if (revision > 0 && keyword.isEmpty()) {
                for (row in activePage?.liveConversations().orEmpty()) {
                    if ((rows[row.id]?.updated ?: 0.0) < row.updated) rows[row.id] = row
                }
            }
            rows
        }
    }
    val items = remember(clips, byVideo, segments, chats?.history, keyword) {
        val summaries = chats?.history.orEmpty().filter { it.matchedQuery.orEmpty() == keyword }.associateBy { "chat:" + it.id }
        val independent = generalSegmentEntries(summaries.flatMap { (id, item) ->
            listOf(
                GeneralSegmentMessage(id, "user", item.title, item.updatedAtMs),
                GeneralSegmentMessage(id, "assistant", item.excerpt, item.updatedAtMs)
            )
        }, ::localDate).map {
            it.copy(messageCount = summaries.getValue(it.id).messageCount, matchedQuery = keyword)
        }
        segments + independent + conversations(clips, byVideo)
    }
    val currentId = page?.activeTopic?.id ?: chats?.current?.entryId
    fun showChat() {
        if (page != null) flow.back()
        navigation.tab.value = MainTab.CHAT
    }
    fun openVideo(thread: VideoConversation) {
        val item = clips[thread.clip] ?: return
        val current = flow.session?.page
        val visit = VideoTopic.fromStorage(thread.clip, thread.track).visit()
        if (current?.video?.clipKey == thread.clip) {
            flow.resume(visit)
        } else {
            showChat()
            flow.open(item.url, VideoOpenMode.READER, visit)
        }
    }
    GeneralChatWorkspace(
        title = segments.firstOrNull { it.id == currentId }?.title
            ?: chats?.current?.turns?.firstOrNull()?.question?.lineSequence()?.firstOrNull() ?: "新聊天",
        items = items,
        currentId = currentId,
        videoKey = videoKey,
        drawer = drawer,
        query = query,
        onQueryChange = { query = it },
        onOpenHistory = {
            archive.refresh()
            clips = archive.videos.associateBy { it.clip }
            revision++
        },
        onCloseHistory = { revision = 0 },
        onNew = {
            focus.clearFocus()
            if (page != null) page.newConversation() else {
                general.value.conversations.newConversation()
                showChat()
            }
        },
        onOpen = { item ->
            focus.clearFocus()
            if (item.videoKey != null) {
                byVideo[item.id]?.let(::openVideo)
            } else {
                if (item.id.startsWith("chat:")) general.value.open(item.id.removePrefix("chat:"))
                else general.value.conversations.selectSegment(item.id)
                showChat()
            }
        },
        modifier = modifier,
        handleBack = { enabled, close -> AppleBack(enabled, close) },
        historyBusy = chats?.listing == true || chats?.changing == true ||
            results?.loading == true || flow.loading || flow.deleting,
        historyError = chats?.error ?: problem ?: archive.error ?: flow.error,
        itemActions = { item ->
            if (item.videoKey == null) {
                ConversationDeleteButton(item) { general.value.delete(item.id) }
            } else byVideo[item.id]?.let { record ->
                ConversationDeleteButton(item) {
                    flow.deleteConversation(record) {
                        if (revision > 0) {
                            clips = archive.videos.associateBy { it.clip }
                            revision++
                        }
                    }
                }
            }
        }
    ) { content() }
}
