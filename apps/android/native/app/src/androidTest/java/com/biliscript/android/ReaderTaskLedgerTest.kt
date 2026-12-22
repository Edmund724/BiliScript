package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.model.ActiveTaskItem
import com.biliscript.android.model.SubtitleTaskKind
import com.biliscript.android.ui.reader.ChatTaskFilter
import com.biliscript.android.ui.reader.ReaderTaskLedger
import com.biliscript.android.ui.reader.TaskKind
import com.biliscript.android.ui.reader.TaskProgressTarget
import com.biliscript.android.ui.reader.TaskTerminal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ReaderTaskLedgerTest {
    @Test
    fun matchedSnapshotKeepsLocalNonSubtitleTasksAndDropsThemOnClipSwitch() {
        val ledger = ReaderTaskLedger()
        ledger.begin(TaskKind.Translation, "translation-local", "正在翻译...")
        ledger.begin(TaskKind.Overview, "overview-local")
        ledger.adoptChat(ActiveTaskItem("chat-local", "chat", conversationId = "conv-1"))
        ledger.begin(TaskKind.Asr, "asr-local", "正在启动语音转写…")
        val incoming = listOf(
            ActiveTaskItem("overview-in", "overview"),
            ActiveTaskItem("translation-in", "translation")
        )
        val filter = ChatTaskFilter(isNewConversation = false, conversationId = "conv-1")

        val adoption = ledger.applyMatchedSnapshot(
            tasks = incoming,
            switchedClip = false,
            chat = filter,
            adoptChat = true,
            adoptOverview = true
        )

        assertEquals(
            listOf("overview-in", "translation-in", "translation-local", "overview-local", "chat-local"),
            ledger.activeTasks.map { it.requestId }
        )
        assertNull(adoption.chat)
        assertEquals("overview-in", adoption.overview?.requestId)
        assertNull(adoption.subtitleChange)
        assertEquals("translation-local", ledger.latestTranslationRequestId)
        assertEquals("asr-local", ledger.latestSubtitleRequestId)

        ledger.applyMatchedSnapshot(
            tasks = incoming,
            switchedClip = true,
            chat = filter,
            adoptChat = true,
            adoptOverview = true
        )
        assertEquals(listOf("overview-in", "translation-in"), ledger.activeTasks.map { it.requestId })
    }

    @Test
    fun eventSnapshotKeepsOnlyLocalOverviewAndAdoptsMatchingChat() {
        val ledger = ReaderTaskLedger()
        ledger.begin(TaskKind.Translation, "translation-local")
        ledger.begin(TaskKind.Overview, "overview-local")
        ledger.adoptChat(ActiveTaskItem("chat-local", "chat", conversationId = "conv-1"))
        ledger.begin(TaskKind.Asr, "asr-local")
        val incoming = listOf(
            ActiveTaskItem("translation-in", "translation"),
            ActiveTaskItem("chat-in", "chat", conversationId = "conv-1")
        )
        val filter = ChatTaskFilter(isNewConversation = false, conversationId = "conv-1")

        val adoption = ledger.applyEventSnapshot(incoming, filter)

        assertEquals(
            listOf("translation-in", "chat-in", "overview-local"),
            ledger.activeTasks.map { it.requestId }
        )
        assertEquals("chat-in", adoption.chat?.requestId)
        assertNull(adoption.overview)
        assertNull(adoption.subtitleChange)
        assertEquals("translation-local", ledger.latestTranslationRequestId)
        assertEquals("overview-local", ledger.latestOverviewRequestId)
    }

    @Test
    fun beginTracksLatestPointersAndProgressTargets() {
        val ledger = ReaderTaskLedger()
        val overview = ledger.begin(TaskKind.Overview, "overview-1")
        val translation = ledger.begin(TaskKind.Translation, "translation-1", "正在翻译...")
        val asr = ledger.begin(TaskKind.Asr, "asr-1", "正在启动语音转写…")
        ledger.adoptChat(ActiveTaskItem("chat-1", "chat", conversationId = "conv-1"))

        assertFalse(overview.subtitleLatestChanged)
        assertFalse(translation.subtitleLatestChanged)
        assertTrue(asr.subtitleLatestChanged)
        assertEquals("overview", overview.task.kind)
        assertEquals("正在翻译...", translation.task.progress)
        assertEquals("overview-1", ledger.latestOverviewRequestId)
        assertEquals("translation-1", ledger.latestTranslationRequestId)
        assertEquals("asr-1", ledger.latestSubtitleRequestId)
        assertEquals(TaskProgressTarget.Overview, ledger.progressTarget("overview-1"))
        assertEquals(TaskProgressTarget.Chat, ledger.progressTarget("chat-1"))
        assertEquals(TaskProgressTarget.Subtitle, ledger.progressTarget("asr-1"))
        assertNull(ledger.progressTarget("translation-1"))
    }

    @Test
    fun terminalClassificationUsesTaskKindBeforeRequestPrefix() {
        val ledger = ReaderTaskLedger()
        ledger.begin(TaskKind.Overview, "overview-1")
        ledger.begin(TaskKind.Translation, "translation-1")
        ledger.begin(TaskKind.Translation, "translation-2")
        ledger.begin(TaskKind.Asr, "asr-2", "正在启动语音转写…")
        ledger.adoptChat(ActiveTaskItem("chat-1", "chat", conversationId = "conv-1"))

        assertEquals(TaskTerminal.Translation(false), ledger.finishTerminal("translation-1", "chat-1"))
        assertEquals(TaskTerminal.Translation(true), ledger.finishTerminal("translation-2", "chat-1"))
        assertEquals(
            listOf("overview-1", "asr-2", "chat-1"),
            ledger.activeTasks.map { it.requestId }
        )
        val chat = ledger.finishTerminal("chat-1", "chat-1") as TaskTerminal.Chat
        assertEquals("conv-1", chat.removedTask?.conversationId)
        assertEquals(TaskTerminal.Overview, ledger.finishTerminal("overview-stale", "chat-1"))
        assertEquals(listOf("overview-1", "asr-2"), ledger.activeTasks.map { it.requestId })
        assertEquals(TaskTerminal.Overview, ledger.finishTerminal("overview-1", "chat-1"))
        val subtitle = ledger.finishTerminal("asr-2", "chat-1") as TaskTerminal.Subtitle
        assertEquals(SubtitleTaskKind.ASR, subtitle.latestKind)
        assertEquals(TaskTerminal.Unmatched, ledger.finishTerminal("other-1", null))
        assertTrue(ledger.activeTasks.isEmpty())
    }

    @Test
    fun readyGuardsRespectLatestPointersAndCleanupScope() {
        val ledger = ReaderTaskLedger()
        ledger.begin(TaskKind.Asr, "asr-1", "p1")
        ledger.begin(TaskKind.Asr, "asr-2", "p2")
        ledger.begin(TaskKind.Translation, "translation-1")
        ledger.begin(TaskKind.Translation, "translation-2")
        ledger.begin(TaskKind.Overview, "overview-1")
        ledger.adoptChat(ActiveTaskItem("chat-1", "chat", conversationId = "conv-1"))

        assertFalse(ledger.acceptSubtitlesReady("asr-1"))
        assertTrue(ledger.acceptSubtitlesReady("asr-2"))
        assertEquals(
            listOf("asr-1", "translation-2", "overview-1", "chat-1"),
            ledger.activeTasks.map { it.requestId }
        )
        assertFalse(ledger.acceptTranslationReady("translation-1"))
        assertTrue(ledger.acceptTranslationReady("translation-2"))
        ledger.complete(TaskKind.Overview, "overview-1")
        ledger.complete(TaskKind.Chat, "chat-1")
        assertEquals(listOf("asr-1"), ledger.activeTasks.map { it.requestId })
        assertEquals("asr-2", ledger.latestSubtitleRequestId)
        ledger.clear()
        assertTrue(ledger.activeTasks.isEmpty())
        assertNull(ledger.latestSubtitleRequestId)
        assertNull(ledger.latestTranslationRequestId)
        assertNull(ledger.latestOverviewRequestId)
    }
}
