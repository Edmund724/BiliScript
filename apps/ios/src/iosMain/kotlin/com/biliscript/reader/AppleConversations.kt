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
import com.biliscript.mobile.reader.ReaderDestination
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.reader.VideoConversation
import com.biliscript.mobile.reader.VideoConversationArchive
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
        thread.updated to ConversationEntry(
            id = id, title = item.title, excerpt = thread.preview,
            contextTitle = listOf(item.author, thread.track).filter(String::isNotBlank).joinToString(" · "),
            updatedLabel = date(thread.updated), url = item.url, messageCount = thread.messageCount,
            videoKey = thread.clip, matchedQuery = thread.matchedQuery
        )
    }.sortedByDescending { it.first }.map { it.second }
}

@Composable
internal fun AppleConversations(
    archive: VideoArchive, flow: VideoFlow, general: Lazy<AppleChatSession>, navigation: AppleHomeNavigation,
    page: ReaderSessionState?, modifier: Modifier = Modifier, content: @Composable () -> Unit
) {
    val focus = LocalFocusManager.current
    val notice = LocalReaderNotice.current
    var revision by remember { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    val keyword = query.trim()
    val videoKey = page?.video?.clipKey
    val drawer = rememberConversationDrawerState(videoKey)
    val chats = if (page == null) general.value.conversations else null
    val date = remember { NSDateFormatter().apply { dateFormat = "yyyy-MM-dd" } }
    fun localDate(ms: Long) = date.stringFromDate(NSDate.dateWithTimeIntervalSince1970(ms / 1000.0))
    val segments by remember(chats) { derivedStateOf { chats?.entries(::localDate).orEmpty() } }
    LaunchedEffect(chats, revision, keyword) {
        if (revision > 0) chats?.refresh(keyword)
    }
    var clips by remember { mutableStateOf(emptyMap<String, LibraryItem>()) }
    val results = if (revision == 0 || page == null) null else rememberConversationSearch(
        archive, revision, keyword, drawer.videoScope
    ) { term, scope ->
        val storage = archive as? VideoConversationArchive ?: return@rememberConversationSearch null
        if (term.isEmpty()) withContext(Dispatchers.Default) { storage.conversationRows(scope) }
        else appleConfiguration { videoConversations(storage, term, scope) }
    }
    val problem = if (results?.failed == true) "无法读取视频对话，请重新打开历史记录。" else null
    val byVideo = remember(results) { results?.items.orEmpty().associateBy { it.id } }
    val items = remember(clips, byVideo, segments, chats?.history, keyword) {
        if (chats == null) conversations(clips, byVideo)
        else {
            val summaries = chats.history.filter { it.matchedQuery.orEmpty() == keyword }.associateBy { "chat:" + it.id }
            val independent = generalSegmentEntries(summaries.flatMap { (id, item) ->
                listOf(
                    GeneralSegmentMessage(id, "user", item.title, item.updatedAtMs),
                    GeneralSegmentMessage(id, "assistant", item.excerpt, item.updatedAtMs)
                )
            }, ::localDate).map {
                it.copy(messageCount = summaries.getValue(it.id).messageCount, matchedQuery = keyword)
            }
            (segments + independent).sortedByDescending { it.createdAtMs }
        }
    }
    val currentId = if (page == null) chats?.current?.entryId else {
        byVideo.values.firstOrNull { it.clip == page.video.clipKey && it.track == page.tracks[page.active].code }?.id
    }
    fun showChat() {
        if (page != null) flow.back()
        navigation.tab.value = MainTab.CHAT
    }
    fun openVideo(thread: VideoConversation) {
        val item = clips[thread.clip] ?: return
        val current = flow.session?.page
        val active = current?.let { it.chats[it.tracks[it.active].code] }
        if (current?.video?.clipKey == thread.clip && active?.generating == true &&
            active.track.code != thread.track) {
            notice("另一个视频任务仍在进行，请完成或停止后再切换对话。")
            return
        }
        val visit = ReaderVisit(thread.track, ReaderDestination.CHAT)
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
            if (page != null) {
                archive.refresh()
                clips = archive.videos.associateBy { it.clip }
            }
            revision++
        },
        onCloseHistory = { revision = 0 },
        onNew = {
            focus.clearFocus()
            general.value.conversations.newConversation()
            showChat()
        },
        onOpen = { item ->
            focus.clearFocus()
            when {
                item.videoKey != null -> byVideo[item.id]?.let(::openVideo)
                item.id.startsWith("chat:") -> general.value.open(item.id.removePrefix("chat:"))
                else -> chats?.selectSegment(item.id)
            }
        },
        modifier = modifier,
        handleBack = { enabled, close -> AppleBack(enabled, close) },
        historyBusy = if (chats != null) chats.listing || chats.changing
            else results?.loading == true || flow.loading || flow.deleting,
        historyError = if (chats != null) chats.error else problem ?: archive.error ?: flow.error,
        itemActions = { item ->
            byVideo[item.id]?.let { record ->
                ConversationDeleteButton(item) {
                    flow.deleteConversation(record) {
                        if (revision > 0) {
                            clips = archive.videos.associateBy { it.clip }
                            revision++
                        }
                    }
                }
            }
            if (chats != null) ConversationDeleteButton(item) { general.value.delete(item.id) }
        }
    ) { content() }
}
