package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import com.biliscript.mobile.chat.ConversationDeleteButton
import com.biliscript.mobile.chat.ConversationEntry
import com.biliscript.mobile.chat.GeneralChatWorkspace
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.settings.VideoOpenMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import platform.Foundation.*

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
            videoKey = thread.clip, matchedQuery = thread.matchedQuery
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
internal fun AppleConversations(
    archive: VideoArchive, flow: VideoFlow, general: Lazy<AppleChatSession>, navigation: AppleHomeNavigation,
    page: ReaderSessionState?, modifier: Modifier = Modifier, content: @Composable () -> Unit
) {
    val focus = LocalFocusManager.current
    val notice = LocalReaderNotice.current
    var revision by remember { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    val keyword = query.trim()
    val chats = if (page == null || revision > 0) general.value.conversations else null
    var clips by remember { mutableStateOf(emptyMap<String, LibraryItem>()) }
    var byVideo by remember(revision, keyword) { mutableStateOf(emptyMap<String, VideoConversation>()) }
    var loading by remember(revision, keyword) { mutableStateOf(revision > 0) }
    var problem by remember(revision, keyword) { mutableStateOf<String?>(null) }
    LaunchedEffect(revision, keyword) {
        if (revision == 0) return@LaunchedEffect
        if (keyword.isNotEmpty()) delay(200)
        chats?.refresh(keyword)
        val storage = archive as? VideoConversationArchive
        val rows = try {
            when {
                storage == null -> null
                keyword.isEmpty() -> withContext(Dispatchers.Default) { storage.listVideoConversations() }
                else -> appleConfiguration { videoConversations(storage, keyword) }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        if (rows == null) problem = "无法读取视频对话，请重新打开历史记录。"
        byVideo = rows.orEmpty().associateBy { it.id }
        loading = false
    }
    val byId = remember(chats?.history, keyword) {
        chats?.history.orEmpty().filter { it.matchedQuery.orEmpty() == keyword }.associateBy { "chat:" + it.id }
    }
    val items = remember(clips, byVideo, byId) { conversations(clips, byVideo, byId) }
    val currentId = if (page == null) "chat:" + chats?.current?.id else {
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
        if (current != null && active?.generating == true &&
            (current.video.clipKey != thread.clip || active.track.code != thread.track)) {
            notice("另一个视频任务仍在进行，请完成或停止后再切换对话。")
            return
        }
        if (current?.video?.clipKey == thread.clip) {
            flow.resume(thread.track)
        } else {
            showChat()
            flow.open(item.url, VideoOpenMode.READER, thread.track)
        }
    }
    GeneralChatWorkspace(
        title = chats?.current?.turns?.firstOrNull()?.question.orEmpty(),
        items = items,
        currentId = currentId,
        videoKey = page?.video?.clipKey,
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
            general.value.conversations.newConversation()
            showChat()
        },
        onOpen = { item ->
            focus.clearFocus()
            byVideo[item.id]?.let { openVideo(it) }
            byId[item.id]?.let { record ->
                general.value.open(record.id)
                showChat()
            }
        },
        modifier = modifier,
        handleBack = { enabled, close -> AppleBack(enabled, close) },
        historyBusy = chats?.listing == true || chats?.changing == true || loading || flow.deleting,
        historyError = problem ?: archive.error ?: chats?.error ?: flow.error.takeIf { page != null },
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
            byId[item.id]?.let { record -> ConversationDeleteButton(item) { general.value.delete(record.id) } }
        }
    ) { content() }
}
