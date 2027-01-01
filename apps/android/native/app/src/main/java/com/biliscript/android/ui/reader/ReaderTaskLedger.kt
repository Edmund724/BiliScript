package com.biliscript.android.ui.reader

import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.SubtitleTaskKind
import java.util.UUID

internal enum class TaskKind(val wire: String) {
    Asr(SubtitleTaskKind.ASR.wire),
    Translation("translation"),
    Overview("overview"),
    Chat("chat");

    val requestPrefix: String get() = "$wire-"
    val subtitleKind: SubtitleTaskKind? get() = SubtitleTaskKind.entries.firstOrNull { it.wire == wire }

    fun newRequestId(): String = "$requestPrefix${UUID.randomUUID()}"

    companion object {
        fun fromWire(wire: String): TaskKind? = entries.firstOrNull { it.wire == wire }

        fun fromRequestId(requestId: String): TaskKind? =
            entries.firstOrNull { requestId.startsWith(it.requestPrefix) }
    }
}

internal fun SubtitleTaskKind.toTaskKind(): TaskKind = when (this) {
    SubtitleTaskKind.ASR -> TaskKind.Asr
}

internal val ActiveTaskItem.taskKind: TaskKind?
    get() = TaskKind.fromWire(kind)

internal data class ChatTaskFilter(val isNewConversation: Boolean, val conversationId: String) {
    fun matches(task: ActiveTaskItem): Boolean =
        task.kind == TaskKind.Chat.wire && !isNewConversation &&
            conversationId.isNotBlank() && task.conversationId == conversationId
}

internal data class TaskStarted(val task: ActiveTaskItem, val subtitleLatestChanged: Boolean = false)

internal data class SnapshotAdoption(
    val chat: ActiveTaskItem? = null,
    val overview: ActiveTaskItem? = null,
    val subtitleChange: ActiveTaskItem? = null
)

internal enum class TaskProgressTarget { Overview, Chat, Subtitle }

internal sealed interface TaskTerminal {
    data object Overview : TaskTerminal
    data class Chat(val removedTask: ActiveTaskItem?) : TaskTerminal
    data class Subtitle(val latestKind: SubtitleTaskKind?) : TaskTerminal
    data class Translation(val applies: Boolean) : TaskTerminal
    data object Unmatched : TaskTerminal
}

internal class ReaderTaskLedger {
    private var _activeTasks: List<ActiveTaskItem> = emptyList()
    val activeTasks: List<ActiveTaskItem> get() = _activeTasks

    private var latestSubtitle: ActiveTaskItem? = null
    private var latestTranslation: String? = null
    private var latestOverview: String? = null

    val latestSubtitleRequestId: String? get() = latestSubtitle?.requestId
    val latestTranslationRequestId: String? get() = latestTranslation
    val latestOverviewRequestId: String? get() = latestOverview

    fun clear() {
        _activeTasks = emptyList()
        latestSubtitle = null
        latestTranslation = null
        latestOverview = null
    }

    fun begin(kind: TaskKind, requestId: String, progress: String = ""): TaskStarted {
        val task = ActiveTaskItem(requestId = requestId, kind = kind.wire, progress = progress)
        val subtitleLatestChanged = if (kind.subtitleKind != null) trackSubtitleTask(task) else false
        _activeTasks = when (kind) {
            TaskKind.Overview, TaskKind.Translation ->
                _activeTasks.filterNot { it.kind == kind.wire } + task
            TaskKind.Asr, TaskKind.Chat -> _activeTasks + task
        }
        when (kind) {
            TaskKind.Overview -> latestOverview = requestId
            TaskKind.Translation -> latestTranslation = requestId
            else -> Unit
        }
        return TaskStarted(task = task, subtitleLatestChanged = subtitleLatestChanged)
    }

    private fun ActiveTaskItem.replaces(other: ActiveTaskItem): Boolean =
        requestId == other.requestId ||
            taskKind == TaskKind.Chat && other.taskKind == TaskKind.Chat && conversationId == other.conversationId

    fun adoptChat(task: ActiveTaskItem) {
        _activeTasks = _activeTasks.filterNot { task.replaces(it) } + task
    }

    fun applyMatchedSnapshot(
        tasks: List<ActiveTaskItem>,
        switchedClip: Boolean,
        chat: ChatTaskFilter,
        adoptChat: Boolean,
        adoptOverview: Boolean
    ): SnapshotAdoption {
        val preserved = if (switchedClip) {
            emptyList()
        } else {
            _activeTasks.filter { existing ->
                existing.subtitleKind == null && tasks.none { it.replaces(existing) }
            }
        }
        _activeTasks = tasks + preserved
        val adoptedChat = if (adoptChat) tasks.firstOrNull(chat::matches) else null
        val adoptedOverview = if (adoptOverview) {
            tasks.firstOrNull { it.kind == TaskKind.Overview.wire }
        } else {
            null
        }
        val subtitleChange = tasks.firstOrNull { it.subtitleKind != null }?.takeIf(::trackSubtitleTask)
        tasks.firstOrNull { it.kind == TaskKind.Translation.wire }?.let { translation ->
            if (latestTranslation == null) latestTranslation = translation.requestId
        }
        return SnapshotAdoption(chat = adoptedChat, overview = adoptedOverview, subtitleChange = subtitleChange)
    }

    fun applyEventSnapshot(
        tasks: List<ActiveTaskItem>,
        chat: ChatTaskFilter,
        chatRequestId: String? = null
    ): SnapshotAdoption {
        // 首次订阅的快照可能早于自动概览注册，缺少任务不代表生成已结束。
        val overview = tasks.firstOrNull { it.kind == TaskKind.Overview.wire }
        val localOverview = _activeTasks.firstOrNull { it.kind == TaskKind.Overview.wire }
        val localChat = _activeTasks.firstOrNull { it.requestId == chatRequestId }
        val incomingChat = tasks.firstOrNull(chat::matches)?.takeIf {
            chatRequestId == null || it.requestId == chatRequestId
        }
        _activeTasks = if (overview == null && localOverview != null) tasks + localOverview else tasks
        if (incomingChat == null && localChat != null) adoptChat(localChat)
        val subtitleChange = tasks.firstOrNull { it.subtitleKind != null }?.takeIf(::trackSubtitleTask)
        tasks.firstOrNull { it.kind == TaskKind.Translation.wire }?.let { translation ->
            if (latestTranslation == null) latestTranslation = translation.requestId
        }
        if (overview != null) latestOverview = overview.requestId
        return SnapshotAdoption(
            chat = incomingChat,
            overview = overview,
            subtitleChange = subtitleChange
        )
    }

    fun progressTarget(requestId: String): TaskProgressTarget? {
        val task = _activeTasks.firstOrNull { it.requestId == requestId }
        return when {
            task?.taskKind == TaskKind.Overview -> TaskProgressTarget.Overview
            task?.taskKind == TaskKind.Chat -> TaskProgressTarget.Chat
            requestId == latestSubtitleRequestId -> TaskProgressTarget.Subtitle
            else -> null
        }
    }

    fun acceptSubtitlesReady(requestId: String): Boolean {
        val current = latestSubtitleRequestId
        if (current != null && requestId != current) return false
        remove(requestId)
        return true
    }

    fun acceptTranslationReady(requestId: String): Boolean {
        val current = latestTranslation
        if (current != null && requestId != current) return false
        complete(TaskKind.Translation, requestId)
        return true
    }

    fun complete(kind: TaskKind, requestId: String) {
        _activeTasks = _activeTasks.filterNot { it.requestId == requestId || kind != TaskKind.Chat && it.kind == kind.wire }
    }

    fun remove(requestId: String): ActiveTaskItem? {
        val removed = _activeTasks.firstOrNull { it.requestId == requestId }
        _activeTasks = _activeTasks.filterNot { it.requestId == requestId }
        return removed
    }

    fun finishTerminal(requestId: String, chatRequestId: String?): TaskTerminal {
        val task = remove(requestId)
        val taskKind = task?.taskKind
        fun matches(kind: TaskKind, latestId: String?) =
            taskKind == kind || requestId == latestId || requestId.startsWith(kind.requestPrefix)

        return when {
            matches(TaskKind.Overview, latestOverview) -> TaskTerminal.Overview
            matches(TaskKind.Chat, chatRequestId) -> TaskTerminal.Chat(task)
            taskKind?.subtitleKind != null || requestId == latestSubtitleRequestId ||
                TaskKind.fromRequestId(requestId)?.subtitleKind != null -> {
                val latestKind = if (requestId == latestSubtitleRequestId) latestSubtitle?.subtitleKind else null
                TaskTerminal.Subtitle(latestKind)
            }
            matches(TaskKind.Translation, latestTranslation) -> {
                val applies = taskKind == TaskKind.Translation ||
                    (latestTranslation != null && requestId == latestTranslation)
                TaskTerminal.Translation(applies)
            }
            else -> TaskTerminal.Unmatched
        }
    }

    private fun trackSubtitleTask(task: ActiveTaskItem): Boolean {
        if (latestSubtitle?.requestId == task.requestId) return false
        latestSubtitle = task
        return true
    }
}
