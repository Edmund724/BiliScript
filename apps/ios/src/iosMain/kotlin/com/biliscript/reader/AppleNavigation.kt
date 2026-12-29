package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.backhandler.BackHandler
import com.biliscript.mobile.navigation.MainTab
import com.biliscript.mobile.reader.VideoArchive
import com.biliscript.mobile.settings.VideoOpenMode

internal val LocalApplePageActive = compositionLocalOf { true }

@OptIn(ExperimentalComposeUiApi::class)
@Composable
internal fun AppleBack(enabled: Boolean, action: () -> Unit) {
    BackHandler(enabled = enabled && LocalApplePageActive.current, onBack = action)
}

internal class AppleHomeNavigation(
    val tab: MutableState<MainTab>, val input: MutableState<String>, val normalizeLink: (String) -> String?
) {
    var showHistory by mutableStateOf(false)
}

private sealed interface Activation {
    class Shortcut(val target: ShortcutTarget) : Activation
    class Task(val target: TaskTarget) : Activation
}

@Composable
internal fun rememberAppleNavigation(
    entry: VideoEntry, archive: VideoArchive?, flow: VideoFlow, general: Lazy<AppleChatSession>?,
    sharedLink: String?, ready: Boolean, notice: suspend (String) -> Unit
): AppleHomeNavigation {
    val tab = rememberSaveable { mutableStateOf(MainTab.COMPANION) }
    val input = rememberSaveable { mutableStateOf(sharedLink.orEmpty()) }
    val home = remember(entry) { AppleHomeNavigation(tab, input, entry::normalizeLink) }
    if (archive == null) return home
    var activation by remember { mutableStateOf<Activation?>(null) }
    DisposableEffect(flow) {
        val shortcuts = (entry as? ShortcutEntry)?.shortcutHost()
        shortcuts?.observe { activation = Activation.Shortcut(it) }
        flow.tasks?.observeTap { activation = Activation.Task(it) }
        onDispose {
            shortcuts?.observe(null)
            flow.tasks?.observeTap(null)
        }
    }
    // 启动时可能尚未完成引导，设置或系统面板也可能挡住目标页面。
    val request = activation
    LaunchedEffect(request, ready, flow.loading, flow.deleting) {
        if (!ready || request == null || flow.loading || flow.deleting) return@LaunchedEffect
        try {
            when (request) {
                is Activation.Shortcut -> {
                    val shortcut = request.target
                    flow.back()
                    home.showHistory = shortcut.history
                    tab.value = if (shortcut.history) MainTab.ME else MainTab.COMPANION
                    shortcut.link?.let { input.value = it }
                }
                is Activation.Task -> {
                    val target = request.target
                    val visit = target.readerVisit()
                    if (visit == null) {
                        val conversations = checkNotNull(general).value.conversations
                        conversations.open(target.id)
                        if (conversations.current.id != target.id) {
                            notice(conversations.error ?: "无法切换对话，请稍后从历史记录打开。")
                            return@LaunchedEffect
                        }
                        flow.back()
                        tab.value = MainTab.CHAT
                    } else {
                        val current = flow.session
                        val page = current?.page
                        val active = page?.let { it.chats[it.tracks[it.active].code] }
                        if (page != null && active?.generating == true && (page.video.clipKey != target.id ||
                                target.track != null && active.track.code != target.track)) {
                            notice("另一个视频任务仍在进行，请稍后从历史记录打开。")
                            return@LaunchedEffect
                        }
                        if (target.kind == TaskKind.TRANSCRIPTION && current?.reader?.clipKey == target.id &&
                            flow.canTranscribe) {
                            flow.back()
                            tab.value = MainTab.COMPANION
                            return@LaunchedEffect
                        }
                        archive.refresh()
                        val item = archive.videos.firstOrNull { it.clip == target.id }
                        if (item == null || archive.error != null) {
                            notice(archive.error ?: "此视频已不在本机书架。")
                            return@LaunchedEffect
                        }
                        if (page?.video?.clipKey == target.id) flow.resume(visit)
                        else flow.open(item.url, VideoOpenMode.READER, visit)
                    }
                }
            }
        } finally {
            if (activation === request) activation = null
        }
    }
    return home
}
