package com.biliscript.reader

import com.biliscript.mobile.reader.GeneralRecallIndex
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.reader.VideoTopic
import com.biliscript.mobile.reader.videoRecallMessages
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import com.biliscript.mobile.chat.ChatFrame
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class VideoTopicRecallTest {
    @Test fun simultaneousQuestionsOnOneTrackKeepTheirOwnAnswers() = runBlocking {
        DesktopSession { yield() }.use { host ->
            val video = host.reader.open()
            val track = video.tracks.first()
            suspend fun answer(question: String): String {
                val frames = mutableListOf<ChatFrame>()
                val topic = VideoTopic.create(video.clipKey, track.code)
                assertTrue(host.reader.ask(Turn(question), track, 0, topicId = topic.id) { frames.add(it) })
                return frames.filter { it.eventType == "token" }.joinToString("") { it.data }
            }
            val first = async { answer("AI") }
            val second = async { answer("幻觉") }
            assertTrue(first.await().contains("包含「AI」"))
            assertTrue(second.await().contains("包含「幻觉」"))
        }
    }

    @Test fun sharedIndexScopesNeighborsAndRemovesOnlyTheDeletedTopic() = runBlocking {
        val archive = TestChatArchive()
        val source = Replay(::asset) { yield() }
        val videoSource = Replay(::asset) { yield() }
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val index = GeneralRecallIndex()
            val general = CoreReader(dispatcher, source, ::installPlatform, archive,
                storage = MemoryStorage(archive, historyIndex = index))
            val video = CoreReader(dispatcher, videoSource, ::installPlatform,
                storage = MemoryStorage(historyIndex = index))
            try {
                val clip = video.open()
                val track = clip.tracks.first()
                val original = VideoTopic(clip.clipKey, track.code)
                val other = VideoTopic.create(clip.clipKey, track.code)
                assertEquals(track.code, original.storageTrack)
                assertEquals(other, VideoTopic.parse(other.id))
                assertEquals(other, VideoTopic.fromStorage(clip.clipKey, other.storageTrack))
                index.replaceVideo(original, videoRecallMessages("""
                    {"turns":[{"question":"介绍 Rust Tokio 调度器","answer":"Tokio 使用 work-stealing 调度器",
                        "quote":"引用私有材料","attachments":[{"text":"文件私有材料"}]}]}
                """))
                index.replaceVideo(other, videoRecallMessages("""
                    {"turns":[{"question":"无关问题","answer":"邻近话题的内容"}]}
                """))
                val old = Turn("介绍 Kotlin 协程", answer = "Kotlin 协程使用结构化并发", segmentId = "old")
                general.saveGeneral(GENERAL_MAIN_STREAM_ID, TurnHistory(old))
                general.backfillGeneralIndex()
                val question = Turn("之前你说过的 Tokio 调度器是什么？", segmentId = "new")
                assertTrue(general.askGeneral(GENERAL_MAIN_STREAM_ID, question) {})
                val prompt = source.messages.toString()
                assertTrue(prompt.contains("work-stealing"))
                assertFalse(prompt.contains("私有材料"))
                assertFalse(prompt.contains("邻近话题的内容"))
                assertTrue(video.ask(Turn("之前你说过的 Kotlin 协程是什么？"), track, 0, topicId = other.id) {})
                assertTrue(videoSource.messages.toString().contains("结构化并发"))
                assertTrue(video.ask(question.copy(segmentId = null), track, 0, topicId = other.id) {})
                assertTrue(videoSource.messages.toString().contains("work-stealing"))
                assertTrue(video.ask(question.copy(segmentId = null), track, 0, topicId = original.id) {})
                assertFalse(videoSource.messages.toString().contains("work-stealing"))
                index.removeVideo(original)
                assertTrue(general.askGeneral(GENERAL_MAIN_STREAM_ID, question) {})
                assertFalse(source.messages.toString().contains("work-stealing"))
            } finally {
                video.close()
                general.close()
            }
        }
    }
}
