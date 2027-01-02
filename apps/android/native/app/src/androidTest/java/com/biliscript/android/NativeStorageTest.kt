package com.biliscript.android

import android.database.sqlite.SQLiteDatabase
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.mobile.reader.CacheMetadata
import com.biliscript.mobile.reader.ChatSchema
import com.biliscript.mobile.reader.LocalRecord
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore
import java.util.UUID

private const val MIB = 1024L * 1024
private const val MAIN_STREAM_KEY = "androidConversation:general:general-main-stream"

internal fun NativeStorage.seedCache(
    key: String, clip: String, family: String, data: String, time: Long, bytes: Long
) = serialized {
    val metadata = CacheMetadata(key, family, clip, bytes, time, time)
    persist("cache", listOf(LocalRecord(key, data, metadata)))
}

@RunWith(AndroidJUnit4::class)
class NativeStorageTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val database = "storage-${UUID.randomUUID()}.db"

    @After
    fun dispose() {
        context.deleteDatabase(database)
        KeyStore.getInstance("AndroidKeyStore").apply {
            load(null)
            if (containsAlias(database)) deleteEntry(database)
        }
    }

    @Test
    fun credentialsAreSanitizedEncryptedAndRecoveredAfterReopen() {
        val marker = UUID.randomUUID().toString()
        NativeStorage(context, database).use {
            it.writeCredential("provider", "\r\n$marker\u0000\u001F\u007F\u0085")
        }
        val path = context.getDatabasePath(database)
        assertFalse(path.readBytes().decodeToString().contains(marker))
        NativeStorage(context, database).use {
            assertTrue(it.readCredential("provider") == marker)
            it.writeCredential("ephemeral", "temp-secret")
            assertEquals("temp-secret", it.readCredential("ephemeral"))
            it.deleteCredential("ephemeral")
            assertEquals(null, it.readCredential("ephemeral"))
            it.writeCredential("other", UUID.randomUUID().toString())
        }
        SQLiteDatabase.openDatabase(path.path, null, SQLiteDatabase.OPEN_READWRITE).use {
            it.execSQL("UPDATE credentials SET value = (SELECT value FROM credentials WHERE name='other') WHERE name='provider'")
        }
        NativeStorage(context, database).use {
            assertTrue(runCatching { it.readCredential("provider") }.isFailure)
        }
    }

    private fun withStorage(block: suspend NativeStorage.(CoreRuntime) -> Unit) = runBlocking {
        NativeStorage(context, database).use { storage ->
            val runtime = CoreRuntime(context, storage)
            try {
                runtime.evaluate("biliscriptCore.settings.getSettings().then(JSON.stringify)")
                storage.block(runtime)
            } finally {
                runtime.close()
            }
        }
    }

    private fun seedLegacyDatabase(assets: Map<String, String>, version: Int) {
        context.openOrCreateDatabase(database, 0, null).use { db ->
            for (table in listOf("preferences", "local_values", "credentials", "user_assets")) {
                db.execSQL("CREATE TABLE $table (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)")
            }
            db.execSQL("""CREATE TABLE cache (
                name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL, family TEXT NOT NULL, clipKey TEXT NOT NULL,
                bytes INTEGER NOT NULL, updatedAtMs INTEGER NOT NULL, lastUsedAtMs INTEGER NOT NULL
            )""")
            assets.forEach { (key, json) ->
                db.execSQL("INSERT INTO user_assets VALUES (?, ?)", arrayOf(key, json.toByteArray()))
            }
            if (version == 2) {
                db.execSQL("CREATE TABLE general_index (name TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL)")
                db.execSQL("INSERT INTO general_index VALUES ('meta', ?)", arrayOf("""{"docs":[]}""".toByteArray()))
            }
            db.version = version
        }
    }

    private fun assertSegment(expected: String, saved: String?, segmentId: String) {
        val row = JSONObject(checkNotNull(saved))
        assertEquals(segmentId, row.remove("segmentId"))
        val messages = row.getJSONArray("messages")
        assertEquals(messages.length(), row.remove("messageCount"))
        assertEquals(false, row.remove("hasImages"))
        repeat(messages.length()) { assertEquals(segmentId, messages.getJSONObject(it).remove("segmentId")) }
        assertEquals(Json.parseToJsonElement(expected), Json.parseToJsonElement(row.toString()))
    }

    @Test
    fun releasedV1ConversationsMoveToMainAndKeepVideoKeysMessagesAndAttachments() {
        val old = compactionRecord("general", "旧通用提问")
        val attachment = JSONObject("""{"name":"原稿.txt","mime":"text/plain","content":"ABC123","byteLength":6}""")
        old.getJSONArray("messages").getJSONObject(0).put("attachments", JSONArray().put(attachment))
        val videoKey = "bilibili|BV1mAam6tEL8|101"
        val video = compactionRecord(videoKey, "视频问题")
            .put("contextRef", JSONObject("""{"site":"bilibili","bvid":"BV1mAam6tEL8","cid":"101"}"""))
            .put("summaryAnchor", JSONObject("""{"text":"分段摘要","coveredMessageCount":2}"""))
        val archiveKey = "androidConversation:general:conv-1"
        val videoAsset = "androidConversation:$videoKey:conv-1"
        seedLegacyDatabase(mapOf(archiveKey to old.toString(), videoAsset to video.toString()), 1)
        withStorage { runtime ->
            assertEquals("true", runtime.evaluate("biliscriptCore.reader.history.backfillGeneralIndex().then(JSON.stringify)"))
            assertTrue(contains("user-asset", MAIN_STREAM_KEY))
            val meta = JSONObject(runtime.evaluate("""__bsStorage.readGeneralIndex('["meta"]')"""))
            assertEquals(12, JSONObject(meta.getString("meta")).getInt("count"))
            val recent = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"recent":12}')"""))
            assertEquals(12, recent.length())
            assertEquals("视频问题", recent.getJSONObject(0).getJSONObject("message").getString("content"))
            assertEquals("旧通用提问", recent.getJSONObject(6).getJSONObject("message").getString("content"))
            assertEquals(6, JSONArray(checkNotNull(latestGeneralTurn("q1"))).length())
        }
        NativeStorage(context, database).use { storage ->
            assertFalse(storage.contains("user-asset", archiveKey))
            assertSegment(video.toString(), storage.read("user-asset", videoAsset), "video:conv-1")
            val loaded = JSONObject(checkNotNull(storage.history.loadGeneralSegment("conv-1")))
            val restored = loaded.getJSONArray("messages").getJSONObject(0).getJSONArray("attachments")
            assertEquals("ABC123", restored.getJSONObject(0).getString("content"))
            val videoRecord = JSONObject(checkNotNull(storage.history.loadConversation(videoKey, "conv-1")))
            assertEquals("视频问题", videoRecord.getJSONArray("messages").getJSONObject(0).getString("content"))
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            val header = JSONObject(checkNotNull(db.readBlob("user_assets", videoAsset)).decodeToString())
            assertFalse(header.has("messages"))
            assertFalse(header.has("summaryAnchor"))
            assertEquals("101", header.getJSONObject("contextRef").getString("cid"))
            val topic = "SELECT clip,track,topic,preview,metadata,summaryAnchor FROM general_topics WHERE assetKey=?"
            db.rawQuery(topic, arrayOf(videoAsset)).use {
                assertTrue(it.moveToFirst())
                assertEquals(videoKey, it.getString(0))
                assertEquals("conv-1", it.getString(1))
                assertEquals("conv-1", it.getString(2))
                assertEquals("周五返航", it.getString(3))
                assertEquals("视频问题", JSONObject(it.getString(4)).getString("label"))
                assertEquals("分段摘要", JSONObject(it.getString(5)).getString("text"))
            }
            val sql = "SELECT COUNT(*) FROM general_messages WHERE segmentId='video:conv-1'"
            assertEquals(6L, db.compileStatement(sql).use { it.simpleQueryForLong() })
        }
    }

    @Test
    fun existingMessageDatabaseKeepsRowsVideoHeaderAndSearchStateOnUpgrade() {
        val clip = "youtube|abcdefghijk|0"
        val key = "androidConversation:$clip:conv-1"
        val header = compactionRecord(clip, "历史内容").apply {
            remove("messages")
            put("segmentId", "video:conv-1")
            put("messageCount", 1)
            put("contextUrl", "https://www.youtube.com/watch?v=abcdefghijk")
            put("summaryAnchor", JSONObject("""{"text":"已有摘要","coveredMessageCount":1}"""))
        }
        seedLegacyDatabase(mapOf(key to header.toString()), 5)
        context.openOrCreateDatabase(database, 0, null).use { db ->
            ChatSchema.messageStatements.forEach(db::execSQL)
            ChatSchema.recallStatements.forEach(db::execSQL)
            val item = """{"id":"q1","segmentId":"video:conv-1","role":"user","content":"历史内容"}"""
            db.execSQL("INSERT INTO general_messages VALUES (42,'q1','video:conv-1',0,'user','','',0,?,?)",
                arrayOf(item.toByteArray(), key))
            db.execSQL("UPDATE general_state SET token=51")
        }
        NativeStorage(context, database).use { storage ->
            val saved = JSONObject(checkNotNull(storage.history.loadConversation(clip, "conv-1")))
            assertEquals("https://www.youtube.com/watch?v=abcdefghijk", saved.getString("contextUrl"))
            assertEquals("已有摘要", saved.getJSONObject("summaryAnchor").getString("text"))
            assertEquals("历史内容", saved.getJSONArray("messages").getJSONObject(0).getString("content"))
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            assertEquals(7, db.version)
            assertEquals(42L, db.compileStatement("SELECT seq FROM general_messages").use { it.simpleQueryForLong() })
            assertEquals(51L, db.compileStatement("SELECT token FROM general_state").use { it.simpleQueryForLong() })
            assertEquals("历史内容", db.topics(key).single().label)
            val stored = JSONObject(checkNotNull(db.readBlob("user_assets", key)).decodeToString())
            assertFalse(stored.has("summaryAnchor"))
        }
    }

    @Test
    fun splitV6TopicsMergeInActivityOrderWithoutReplacingVideoAnchors() {
        val latest = compactionRecord("general", "最近的问题").put("updatedAt", 9L)
            .put("summaryAnchor", JSONObject("""{"text":"最近摘要","coveredMessageCount":2}"""))
        val earlier = compactionRecord("general", "早期的问题").put("id", "early")
        val clip = "youtube|abcdefghijk|0"
        val video = compactionRecord(clip, "视频问题")
            .put("summaryAnchor", JSONObject("""{"text":"视频摘要","coveredMessageCount":2}"""))
        NativeStorage(context, database).use { storage ->
            storage.persist("user-asset", listOf(
                LocalRecord("androidConversation:general:conv-1", latest.toString()),
                LocalRecord("androidConversation:general:early", earlier.toString()),
                LocalRecord("androidConversation:$clip:conv-1", video.toString())
            ))
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            db.version = 6
            val sql = "SELECT COUNT(*) FROM general_topics WHERE summaryAnchor<>''"
            assertEquals(2L, db.compileStatement(sql).use { it.simpleQueryForLong() })
        }
        NativeStorage(context, database).use { storage ->
            val current = JSONObject(checkNotNull(storage.history.loadGeneralSegment(null)))
            assertEquals("conv-1", current.getString("lastSegmentId"))
            assertEquals(12, current.getInt("messageCount"))
            assertEquals("最近的问题", current.getJSONArray("messages").getJSONObject(0).getString("content"))
            val anchor = JSONObject(checkNotNull(storage.read("user-asset", "generalSummary:conv-1")))
            assertEquals("最近摘要", anchor.getString("text"))
            assertSegment(video.toString(), storage.history.loadConversation(clip, "conv-1"), "video:conv-1")
        }
        NativeStorage(context, database).use { storage ->
            assertEquals(listOf("conv-1", "early"), storage.generalTopics().map { it.segmentId })
            assertFalse(storage.contains("user-asset", "androidConversation:general:conv-1"))
            assertFalse(storage.contains("user-asset", "androidConversation:general:early"))
        }
    }

    @Test
    fun failedMergeRollsBackMovedMessagesAndDeletedAssetsTogether() {
        val key = "androidConversation:general:conv-1"
        val archive = compactionRecord("general", "旧话题").toString()
        NativeStorage(context, database).use { storage ->
            storage.persist("user-asset", listOf(LocalRecord(key, archive)))
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            db.version = 6
            db.execSQL("""CREATE TRIGGER fail_merge AFTER DELETE ON user_assets WHEN OLD.name='$key'
                BEGIN SELECT RAISE(ABORT,'migration aborted'); END""")
        }
        NativeStorage(context, database).use { storage ->
            assertTrue(runCatching { storage.contains("user-asset", MAIN_STREAM_KEY) }.isFailure)
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            assertEquals(6, db.version)
            assertEquals(null, db.readBlob("user_assets", MAIN_STREAM_KEY))
            assertEquals("旧话题", db.topics(key).single().label)
            val saved = GeneralStreamSql { db }.load(key)
            assertSegment(archive, saved?.toString(), "legacy:conv-1")
            assertEquals(0L, db.compileStatement("SELECT COUNT(*) FROM general_stream").use { it.simpleQueryForLong() })
        }
    }

    @Test
    fun legacyImportKeepsCurrentSegmentAndRemapsSummaryAndQuizWhenMessageIdsCollide() {
        val main = compactionRecord("general", "正在讨论").put("id", "general-main-stream")
        main.getJSONArray("messages").getJSONObject(0).put("segmentId", "latest")
        main.getJSONArray("messages").getJSONObject(2).put("segmentId", "latest")
        main.getJSONArray("messages").getJSONObject(4).put("segmentId", "latest")
        val archive = compactionRecord("general", "以前的问题")
            .put("summaryAnchor", JSONObject("""{"text":"早期摘要","coveredMessageCount":2,"coveredMessageIds":["q1","a1"]}"""))
        val key = "androidConversation:general:conv-1"
        seedLegacyDatabase(mapOf(
            key to archive.toString(), "quiz:$key" to """{"a1:0":{"source":"已有答案"}}""",
            "androidConversation:general:latest" to compactionRecord("general", "同名旧话题").put("id", "latest").toString(),
            MAIN_STREAM_KEY to main.toString()
        ), 1)
        NativeStorage(context, database).use { storage ->
            assertFalse(storage.contains("user-asset", key))
            assertFalse(storage.contains("user-asset", "androidConversation:general:latest"))
        }
        NativeStorage(context, database).use { storage ->
            assertEquals(setOf("正在讨论", "以前的问题", "同名旧话题"), storage.generalTopics().map { it.label }.toSet())
            val selected = JSONObject(checkNotNull(storage.history.loadGeneralSegment(null)))
            assertEquals("latest", selected.getString("lastSegmentId"))
            assertEquals(18, selected.getInt("messageCount"))
            assertEquals("正在讨论", selected.getJSONArray("messages").getJSONObject(0).getString("content"))
            val old = JSONObject(checkNotNull(storage.history.loadGeneralSegment("conv-1")))
            assertEquals(6, old.getJSONArray("messages").length())
            val answer = old.getJSONArray("messages").getJSONObject(1).getString("id")
            assertTrue(answer != "a1")
            val anchor = JSONObject(checkNotNull(storage.read("user-asset", "generalSummary:conv-1")))
            assertEquals(answer, anchor.getJSONArray("coveredMessageIds").getString(1))
            assertEquals("早期摘要", anchor.getString("text"))
            val quiz = JSONObject(storage.history.loadQuiz("general", "general-main-stream", "$answer:0").toString())
            assertEquals("已有答案", quiz.getString("source"))
            assertFalse(storage.contains("user-asset", key))
            assertFalse(storage.contains("user-asset", "quiz:$key"))
        }
    }

    @Test
    fun topicPagesAndAnchorsStayIsolatedAcrossReopenAndDeletion() {
        val main = compactionRecord("general", "首问").put("id", "general-main-stream")
        val rows = main.getJSONArray("messages")
        rows.getJSONObject(0).put("segmentId", "seg-a")
        rows.getJSONObject(2).put("segmentId", "seg-b")
        rows.getJSONObject(4).put("segmentId", "seg-a")
        val anchor = """{"text":"摘要","coveredMessageCount":2}"""
        NativeStorage(context, database).use { storage ->
            storage.persist("user-asset", listOf(
                LocalRecord("generalSummary:seg-a", anchor),
                LocalRecord(MAIN_STREAM_KEY, main.toString()),
                LocalRecord("generalSummary:seg-b", anchor)
            ))
            assertEquals(2, storage.generalTopics().size)
            val page = storage.generalStream.readPage(MAIN_STREAM_KEY, "seg-a", 1, 2)
            assertEquals("a1", JSONObject(page.first().toString()).getString("id"))
            assertEquals("q3", JSONObject(page.last().toString()).getString("id"))
            assertEquals(2, JSONArray(storage.latestGeneralTurn("q2")!!).length())
            assertTrue(storage.deleteGeneralSegment("seg-a"))
        }
        NativeStorage(context, database).use { storage ->
            assertFalse(storage.contains("user-asset", "generalSummary:seg-a"))
            assertEquals(anchor, storage.read("user-asset", "generalSummary:seg-b"))
            assertEquals("seg-b", storage.generalTopics().single().segmentId)
            val selected = JSONObject(storage.generalStream.readSegment(null).toString())
            assertEquals("seg-b", selected.getString("lastSegmentId"))
            assertEquals(2, selected.getInt("messageCount"))
            assertEquals(2, selected.getJSONArray("messages").length())
            storage.history.deleteConversation("general", "general-main-stream")
            assertFalse(storage.contains("user-asset", "generalSummary:seg-b"))
            assertTrue(storage.generalTopics().isEmpty())
        }
    }

    @Test
    fun sharedRecallKeepsSameIdVideosDistinctDuringEditsAndDeletion() = withStorage { runtime ->
        val clip = "bilibili|BV1mAam6tEL8|101"
        val other = "youtube|abcdefghijk|0"
        val videoKey = "androidConversation:$clip:conv-1"
        val main = compactionRecord("general", "普通提问").put("id", "general-main-stream")
        val second = compactionRecord(other, "另一视频").toString()
        persist("user-asset", listOf(
            LocalRecord(videoKey, compactionRecord(clip, "首个视频").toString()),
            LocalRecord(MAIN_STREAM_KEY, main.toString()),
            LocalRecord("androidConversation:$other:conv-1", second)
        ))
        fun videoSequence(id: String) = context.openOrCreateDatabase(database, 0, null).use { db ->
            db.compileStatement("SELECT seq FROM general_messages WHERE assetKey=? AND id=?").use {
                it.bindString(1, videoKey)
                it.bindString(2, id)
                it.simpleQueryForLong()
            }
        }
        val savedMain = read("user-asset", MAIN_STREAM_KEY)
        val backfill = "biliscriptCore.reader.history.backfillGeneralIndex().then(JSON.stringify)"
        assertEquals("true", runtime.evaluate(backfill))
        val before = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"recent":30}')"""))
        val oldId = before.getJSONObject(0).getString("id")
        val otherId = before.getJSONObject(12).getString("id")
        assertTrue(oldId != otherId && oldId != "q1" && otherId != "q1")
        val unchanged = videoSequence("a1")
        val edited = compactionRecord(clip, "修改视频").toString()
        persist("user-asset", listOf(LocalRecord(videoKey, edited)))
        assertSegment(edited, history.loadConversation(clip, "conv-1"), "video:conv-1")
        assertEquals(unchanged, videoSequence("a1"))
        assertEquals(savedMain, read("user-asset", MAIN_STREAM_KEY))
        assertEquals(6, JSONArray(latestGeneralTurn("q1")!!).length())
        val dirty = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"dirty":10}')"""))
        assertEquals(2, dirty.length())
        assertEquals(oldId, dirty.getJSONObject(0).getString("id"))
        assertFalse(dirty.getJSONObject(0).has("message"))
        val editedId = dirty.getJSONObject(1).getString("id")
        val video = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"around":"$editedId","radius":99}')"""))
        assertEquals(6, video.length())
        assertEquals("修改视频", video.getJSONObject(0).getJSONObject("message").getString("content"))
        assertEquals("true", runtime.evaluate(backfill))
        assertEquals("[]", runtime.evaluate("""__bsStorage.readGeneralMessages('{"segmentId":"video:conv-1"}')"""))
        val around = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"around":"q1","radius":99}')"""))
        assertEquals(6, around.length())
        assertEquals("普通提问", around.getJSONObject(0).getJSONObject("message").getString("content"))
        history.deleteConversation(clip, "conv-1")
        assertEquals(null, history.loadConversation(clip, "conv-1"))
        assertEquals(savedMain, read("user-asset", MAIN_STREAM_KEY))
        history.deleteConversation("general", "general-main-stream")
        assertEquals("[]", runtime.evaluate("""__bsStorage.readGeneralMessages('{"ids":["q1"]}')"""))
        assertSegment(second, history.loadConversation(other, "conv-1"), "video:conv-1")
        assertEquals("true", runtime.evaluate(backfill))
        val index = JSONObject(runtime.evaluate("""__bsStorage.readGeneralIndex('["meta"]')"""))
        assertEquals(6, JSONObject(index.getString("meta")).getInt("count"))
        val rest = JSONArray(runtime.evaluate("""__bsStorage.readGeneralMessages('{"ids":["$editedId","$oldId","$otherId"]}')"""))
        assertEquals(1, rest.length())
        assertEquals("另一视频", rest.getJSONObject(0).getJSONObject("message").getString("content"))
    }

    @Test
    fun nativeIndexScoringHonorsTiesAndReportsMissingOrDamagedPages() = withStorage { runtime ->
        val batch = JSONObject(runtime.evaluate("__bsStorage.prepareGeneralIndex('probe')"))
        var token = batch.getLong("token")
        suspend fun write(changes: String) {
            val payload = JSONObject.quote(changes)
            assertEquals("true", runtime.evaluate("__bsStorage.writeGeneralIndex($payload, $token)"))
            token++
        }
        suspend fun score(ties: String, block: Int = 0) = runtime.evaluate("""
            __bsStorage.scoreGeneralBlocks(JSON.stringify({
                average: 1, threshold: 1, terms: [{key: "A", shard: 1, factor: 1}],
                plans: [[$block, 0]], tieBlocks: $ties
            }))
        """.trimIndent())
        // 唯一消息的长度、词 A 的词频和 BM25 分数均为 1，恰好等于当前末位。
        write("""{"L:0":"AAAAAAAA8D8=","P:0:1":"AUEAAUE="}""")
        assertEquals("[0]", score("[0]"))
        assertEquals("[]", score("[]"))
        assertEquals("null", score("[1]", 1))
        write("""{"P:0:1":null}""")
        assertEquals("null", score("[0]"))
        write("""{"P:0:1":"AUEA"}""")
        assertEquals("null", score("[0]"))
        write("""{"P:0:1":"AUEAAQEB"}""")
        assertEquals("[0]", score("[0]"))
        write("""{"L:0":"AAAA"}""")
        assertEquals("null", score("[0]"))
        write("""{"L:0":"AAAAAAAA8D8=\nAAAAAAAA8D8=","P:0:1":"\nAUEAAUE="}""")
        assertEquals("null", score("[0]"))
        assertEquals("[1]", score("[1]", 1))
        write("""{"P:0:1":"AUEAAUE=\n"}""")
        assertEquals("null", score("[0]"))
        write(JSONObject().put("P:0:1", "AUEAAUE=" + "\n".repeat(16) + "AUEAAUE=").toString())
        assertEquals("null", score("[0]"))
        write("""{"P:0:1":"AUEAAUF="}""")
        assertEquals("null", score("[0]"))
        write("""{"P:0:1":"AUEAAUE=","L:0":"AAAAAAAA8D8AAAAAAADwPx=="}""")
        assertEquals("null", score("[0]"))
    }

    @Test
    fun replacingOldSearchIndexLeavesSourceRowsAndSummariesIntact() {
        val main = compactionRecord("general", "旧段").put("id", "general-main-stream")
        val rows = main.getJSONArray("messages")
        rows.getJSONObject(0).put("segmentId", "seg-a")
        rows.getJSONObject(2).put("segmentId", "seg-b")
            .put("attachments", JSONArray("""[{"name":"条件.txt","mime":"text/plain","content":"QX4729","byteLength":6}]"""))
        val anchor = """{"text":"轨道周期","coveredMessageCount":2,"coveredMessageIds":["q1","a1"],"boundaryHash":"n41lai"}"""
        val videoKey = "androidConversation:bilibili|BV1mAam6tEL8|101:conv-1"
        val video = compactionRecord("bilibili|BV1mAam6tEL8|101", "视频问题").toString()
        val all = """__bsStorage.readGeneralMessages('{"recent":10}')"""
        val before = NativeStorage(context, database).use { storage ->
            storage.persist("user-asset", listOf(
                LocalRecord(MAIN_STREAM_KEY, main.toString()),
                LocalRecord("generalSummary:seg-a", anchor),
                LocalRecord(videoKey, video)
            ))
            storage.read("user-asset", MAIN_STREAM_KEY)
        }
        withStorage { runtime ->
            val batch = JSONObject(runtime.evaluate("__bsStorage.prepareGeneralIndex('4-fallback')"))
            val token = batch.getLong("token")
            val old = """{"old-key":"旧分块","meta":"旧统计"}"""
            assertEquals("true", runtime.evaluate("""__bsStorage.writeGeneralIndex('$old', $token)"""))
            assertEquals("[]", runtime.evaluate("""__bsStorage.readGeneralMessages('{"dirty":10}')"""))
            val original = runtime.evaluate(all)
            assertEquals("true", runtime.evaluate("biliscriptCore.reader.history.backfillGeneralIndex().then(JSON.stringify)"))
            val entries = JSONObject(runtime.evaluate("""__bsStorage.readGeneralIndex('["old-key","meta","l:0"]')"""))
            assertFalse(entries.has("old-key"))
            assertEquals(12 * Double.SIZE_BYTES, Base64.decode(entries.getString("l:0"), Base64.DEFAULT).size)
            assertEquals(12, JSONObject(entries.getString("meta")).getInt("count"))
            assertEquals(original, runtime.evaluate(all))
            assertEquals("[]", runtime.evaluate("""__bsStorage.readGeneralMessages('{"dirty":10}')"""))
            assertEquals(anchor, runtime.evaluate("__bsStorage.readGeneralSummary('seg-a')"))
            assertSegment(video, read("user-asset", videoKey), "video:conv-1")
            assertEquals(before, read("user-asset", MAIN_STREAM_KEY))
        }
    }

    @Test
    fun migratesLargeMessagesAlongsideVideoAndArchiveSegments() {
        val main = compactionRecord("general", "轨道参数").put("id", "general-main-stream")
        val rows = main.getJSONArray("messages")
        val largeReply = "遥测".repeat(360_000)
        rows.getJSONObject(0).put("segmentId", "seg-a")
        rows.getJSONObject(2).put("segmentId", "seg-a").put("attachments", JSONArray(
            """[{"name":"旧记录.txt","mime":"text/plain","content":"QX4729","byteLength":6}]"""
        ))
        rows.getJSONObject(3).put("content", largeReply)
        rows.getJSONObject(4).put("segmentId", "seg-b")
        val videoKey = "androidConversation:bilibili|BV1mAam6tEL8|101:conv-1"
        val video = compactionRecord("bilibili|BV1mAam6tEL8|101", "视频问题").toString()
        val archiveKey = "androidConversation:general:conv-1"
        val archive = compactionRecord("general", "归档问题").toString()
        val anchor = """{"text":"轨道周期","coveredMessageCount":2,"coveredMessageIds":["q1","a1"],"boundaryHash":"n41lai"}"""
        seedLegacyDatabase(mapOf(
            MAIN_STREAM_KEY to main.toString(), videoKey to video, archiveKey to archive, "generalSummary:seg-a" to anchor
        ), 2)
        withStorage { runtime ->
            val latest = JSONObject(runtime.evaluate("__bsStorage.readGeneralSegment()"))
            assertEquals(12, latest.getInt("messageCount"))
            val segment = latest.getJSONArray("messages")
            assertEquals(2, segment.length())
            assertEquals("q3", segment.getJSONObject(0).getString("id"))
            assertEquals("seg-b", segment.getJSONObject(1).getString("segmentId"))
            assertEquals(anchor, runtime.evaluate("__bsStorage.readGeneralSummary('seg-a')"))
            assertSegment(video, read("user-asset", videoKey), "video:conv-1")
            assertFalse(contains("user-asset", archiveKey))
            val merged = JSONObject(checkNotNull(history.loadGeneralSegment("conv-1")))
            assertEquals("归档问题", merged.getJSONArray("messages").getJSONObject(0).getString("content"))
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            assertEquals(7, db.version)
            assertEquals(18L, db.compileStatement("SELECT COUNT(*) FROM general_messages").use { it.simpleQueryForLong() })
            val header = db.rawQuery("SELECT value FROM user_assets WHERE name=?", arrayOf(MAIN_STREAM_KEY)).use {
                check(it.moveToFirst())
                JSONObject(it.getBlob(0).decodeToString())
            }
            assertFalse(header.has("messages"))
            assertEquals(2L, header.getLong("updatedAt"))
        }
        NativeStorage(context, database).use { storage ->
            val saved = JSONObject(checkNotNull(storage.history.loadConversation("general", "general-main-stream")))
            val messages = saved.getJSONArray("messages")
            assertEquals(12, messages.length())
            assertEquals("seg-a", messages.getJSONObject(1).getString("segmentId"))
            val attachment = messages.getJSONObject(2).getJSONArray("attachments").getJSONObject(0)
            assertEquals("QX4729", attachment.getString("content"))
            assertTrue(largeReply == messages.getJSONObject(3).getString("content"))
            assertEquals("a3", messages.getJSONObject(5).getString("id"))
        }
    }

    @Test
    fun malformedVideoRollsBackReleasedSchemaAndData() {
        val videoKey = "androidConversation:youtube|abcdefghijk|0:conv-1"
        val archiveKey = "androidConversation:general:conv-1"
        val archive = compactionRecord("general", "旧通用提问").toString()
        val broken = """{"id":"conv-1","messages":[{"role":"user","content":"保留原文"},null]}"""
        seedLegacyDatabase(mapOf(archiveKey to archive, videoKey to broken), 1)
        NativeStorage(context, database).use { storage ->
            assertTrue(runCatching { storage.contains("user-asset", videoKey) }.isFailure)
        }
        context.openOrCreateDatabase(database, 0, null).use { db ->
            assertEquals(1, db.version)
            val sql = "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='general_messages'"
            assertEquals(0L, db.compileStatement(sql).use { it.simpleQueryForLong() })
            assertEquals(archive, db.readBlob("user_assets", archiveKey)?.decodeToString())
            assertEquals(broken, db.readBlob("user_assets", videoKey)?.decodeToString())
        }
    }

    @Test
    fun deleteDuringBackfillRejectsStaleGeneralIndex() {
        val main = compactionRecord("general", "轨道参数").put("id", "general-main-stream")
        seedLegacyDatabase(mapOf(MAIN_STREAM_KEY to main.toString()), 2)
        withStorage { runtime ->
            val batch = JSONObject(runtime.evaluate("__bsStorage.prepareGeneralIndex('test')"))
            assertEquals(6, batch.getJSONArray("changes").length())
            val token = batch.getLong("token")
            history.deleteConversation("general", "general-main-stream")
            assertEquals("stale", runtime.evaluate("""__bsStorage.writeGeneralIndex('{"d:q1":"旧词条"}', $token)"""))
            assertEquals("{}", runtime.evaluate("""__bsStorage.readGeneralIndex('["d:q1"]')"""))
            assertEquals("[]", runtime.evaluate("""__bsStorage.readGeneralMessages('{"ids":["q1"]}')"""))
            assertEquals(null, history.loadConversation("general", "general-main-stream"))
        }
    }

    @Test
    fun encryptedLocalRecordsPreserveNestedPreferencesAndSeparateScopes() {
        val marker = UUID.randomUUID().toString()
        NativeStorage(context, database).use {
            it.persist("sync", listOf(LocalRecord("palette", "\"dark\"")))
            it.persist("local", listOf(
                LocalRecord("palette", "null"),
                LocalRecord("aiProviderKeys", """{"primary":"\r$marker\n"}"""),
                LocalRecord("providers", """[{"apiKey":"$marker\u0085","label":"a\nb"}]""")
            ))
        }
        assertFalse(context.getDatabasePath(database).readBytes().decodeToString().contains(marker))
        NativeStorage(context, database).use {
            val keys = JSONObject(checkNotNull(it.read("local", "aiProviderKeys")))
            val provider = JSONArray(checkNotNull(it.read("local", "providers"))).getJSONObject(0)
            assertTrue(keys.getString("primary") == marker)
            assertTrue(provider.getString("apiKey") == marker)
            assertEquals("a\nb", provider.getString("label"))
            assertEquals("null", it.read("local", "palette"))
            assertEquals(null, it.read("local", "absent"))
            it.remove("local", listOf("palette", "providers"))
            assertEquals("\"dark\"", it.read("sync", "palette"))
            assertEquals(listOf("aiProviderKeys"), it.keys("local"))
        }
    }

    @Test
    fun alternatingSettingsEditsAcrossWorkersPreserveBothChangesAfterReopen() {
        withStorage { first ->
            val second = CoreRuntime(context, this)
            try {
                second.evaluate("biliscriptCore.settings.saveSettings({readerTheme:'dark'}).then(() => '')")
                first.evaluate("biliscriptCore.settings.saveSettings({readerPalette:'editorial'}).then(() => '')")
                val current = JSONObject(second.evaluate("biliscriptCore.settings.getSettings().then(JSON.stringify)"))
                assertEquals("dark", current.getString("readerTheme"))
                assertEquals("editorial", current.getString("readerPalette"))
            } finally {
                second.close()
            }
        }
        withStorage { runtime ->
            val restored = JSONObject(runtime.evaluate("biliscriptCore.settings.getSettings().then(JSON.stringify)"))
            assertEquals("dark", restored.getString("readerTheme"))
            assertEquals("editorial", restored.getString("readerPalette"))
        }
    }

    @Test
    fun conversationLimitKeepsTheCurrentRecordEvenWithAnOlderTimestamp() {
        withStorage { runtime ->
            val before = runtime.evaluate("""(async () => {
                const history = biliscriptCore.reader.history;
                const write = (i, updatedAt) => history.saveConversation("clip", {
                  id: "conv-" + i, kind: "chat", contextKey: "clip", title: "问题 " + i,
                  messages: [{ role: "user", content: "问题 " + i }], createdAt: i, updatedAt
                });
                await Promise.all(Array.from({length:22}, (_, i) => write(i + 1, i + 1)));
                const size = (await history.listConversations("clip")).length;
                await biliscriptCore.settings.saveSettings({chatHistoryMaxCount:20});
                await write(23, 0);
                return String(size);
            })()""")
            assertEquals("22", before)
        }
        withStorage { runtime ->
            val after = runtime.evaluate("""(async () => {
                const rows = await biliscriptCore.reader.history.listConversations("clip");
                return JSON.stringify([rows.length, rows[0].id, rows.at(-2).id, rows.at(-1).id]);
            })()""")
            assertEquals("""[20,"conv-22","conv-4","conv-23"]""", after)
        }
    }

    @Test
    fun changingAndImportingCacheBudgetProtectsLeasesAndPersistsAcrossReopen() {
        withStorage { runtime ->
            persist("user-asset", listOf(LocalRecord("draft", "\"重要草稿\"")))
            acquire(this, "active")
            seedCache("active", "active", "analysis", "1", 1, 30 * MIB)
            seedCache("old", "old", "analysis", "2", 2, 30 * MIB)
            seedCache("new", "new", "analysis", "3", 3, 20 * MIB)
            runtime.evaluate("biliscriptCore.settings.saveSettings({videoCacheMaxMb:50}).then(() => '')")
            assertEquals(listOf("active", "new"), keys("cache"))
            release(this, "active")
            runtime.evaluate("biliscriptCore.settings.saveSettings({videoCacheMaxMb:150}).then(() => '')")
            seedCache("extra", "extra", "analysis", "4", 4, 40 * MIB)
            assertEquals(90 * MIB, getCacheTotalBytes())
            runtime.evaluate("""
                biliscriptCore.settings.importSettings(JSON.stringify({
                  app:"biliscript", schemaVersion:1, includesSecrets:false, settings:{videoCacheMaxMb:50}
                })).then(() => '')
            """)
            assertEquals(listOf("extra"), keys("cache"))
        }
        withStorage { runtime ->
            seedCache("latest", "latest", "analysis", "5", 5, 20 * MIB)
            assertEquals("50", runtime.evaluate("biliscriptCore.settings.getSettings().then(s => String(s.videoCacheMaxMb))"))
            assertEquals(listOf("latest"), keys("cache"))
            assertEquals("\"重要草稿\"", read("user-asset", "draft"))
        }
    }

    @Test
    fun cacheEvictsOldestInactiveEntryAndOnlyExplicitTouchUpdatesRecency() = withStorage {
        val first = Any()
        acquire(first, "busy")
        acquire(this, "busy")
        release(first, "busy")
        val budget = 150 * MIB
        seedCache("busy", "busy", "sub", "\"x\"", 1, budget - 9)
        seedCache("old", "old", "sub", "\"字幕\"", 2, 6)
        seedCache("new", "new", "sub", "\"abc\"", 3, 3)
        assertEquals(budget, getCacheTotalBytes())
        val before = metadata()
        readCacheEntry("old")
        readCacheEntry("new")
        keys("cache")
        assertEquals(before, metadata())
        touch("old", 4)
        touch("old", 1)
        seedCache("next", "next", "sub", "\"文\"", 5, 3)
        assertEquals(listOf("busy", "next", "old"), keys("cache"))
        val touched = metadata().single { it.key == "old" }
        assertEquals(4L, touched.lastUsedAtMs)
        assertEquals(2L, touched.updatedAtMs)
        assertEquals(setOf("busy"), active())
        val report = JSONObject(evict(0).toString())
        assertEquals("""["old","next"]""", report.getJSONArray("evictedKeys").toString())
        assertEquals(9L, report.getLong("freedBytes"))
        assertEquals(budget - 9, report.getLong("remainingBytes"))
        assertEquals("""["busy"]""", report.getJSONArray("protectedClipKeys").toString())
        release(this, "busy")
        evict(0)
        assertEquals(0L, getCacheTotalBytes())
    }

    @Test
    fun activePartProtectsSharedArtifactsAndAllowsEvictionOfOtherParts() = withStorage {
        val clip = "bilibili|BV1test|123"
        acquire(this, clip)
        seedCache("subtitle", clip, "subtitle", "1", 1, 1)
        seedCache("other", "bilibili|BV1test|456", "subtitle", "2", 2, 1)
        seedCache("final", clip, "analysis", "3", 3, 1)
        seedCache("shared", "BV1test", "summary", "4", 4, 1)
        seedCache("pressure", clip, "segment", "5", 5, 150 * MIB - 3)
        assertEquals(listOf("final", "pressure", "shared", "subtitle"), keys("cache"))
        evict(0)
        assertEquals("1", readCacheEntry("subtitle"))
        assertEquals("3", readCacheEntry("final"))
        assertEquals("4", readCacheEntry("shared"))
        release(this, clip)
        evict(0)
        assertEquals(0L, getCacheTotalBytes())
    }

    @Test
    fun restartReclaimsAbandonedLocksAndClearingCachePreservesLargeUserAssets() {
        val text = JSONObject.quote("a".repeat(3 * MIB.toInt()))
        withStorage {
            persist("user-asset", listOf(
                LocalRecord("draft", text), LocalRecord("highlights", "[4]"), LocalRecord("history", """["chat"]""")
            ))
            acquire(this, "busy")
            seedCache("busy", "busy", "segment", "1", 1, 150 * MIB + 1)
        }
        NativeStorage(context, database).use { assertEquals(150 * MIB + 1, it.getCacheTotalBytes()) }
        withStorage {
            assertEquals(0L, getCacheTotalBytes())
            assertTrue(text == read("user-asset", "draft"))
            seedCache("copy", "copy", "sub", text, 2, 3 * MIB)
            assertTrue(text == readCacheEntry("copy"))
        }
        NativeStorage(context, database).use {
            assertEquals(3 * MIB, it.getCacheTotalBytes())
            it.clearCache()
            assertEquals(0L, it.getCacheTotalBytes())
        }
        NativeStorage(context, database).use {
            assertTrue(it.metadata().isEmpty())
            assertEquals(listOf("draft", "highlights", "history"), it.keys("user-asset"))
            assertEquals("[4]", it.read("user-asset", "highlights"))
            assertEquals("""["chat"]""", it.read("user-asset", "history"))
        }
    }

    @Test
    fun nativeConversationHistoryMatchesWorkerSearchLoadAndDelete() {
        withStorage { runtime ->
            runtime.evaluate("""(async () => {
                const history = biliscriptCore.reader.history;
                await history.saveConversation("clip-a", {
                  id: "conv-think", kind: "chat", contextKey: "clip-a",
                  title: "普通标题", contextTitle: "B站视频A", contextUrl: "https://www.bilibili.com/video/BV1testA",
                  isVideoContext: true, createdAt: 10, updatedAt: 100, contextRef: { bvid: "BV1testA", cid: "1001" },
                  messages: [
                    { role: "user", content: "<quoted_message>引文</quoted_message> 真实问题量子计算", quote: { role: "assistant", text: "引文" } },
                    { role: "assistant", content: "<think>隐藏思考secret词</think>正式回答包含可见结论" }
                  ]
                });
                await history.saveConversation("clip-a", {
                  id: "conv-skill", kind: "chat", contextKey: "clip-a",
                  title: "斜杠会话", contextTitle: "B站视频A", contextUrl: "https://www.bilibili.com/video/BV1testA",
                  isVideoContext: true, createdAt: 20, updatedAt: 200, contextRef: null,
                  messages: [
                    { role: "user", content: "展开提示词", userInput: "总结重点", slashSkill: { id: "builtin:sum", command: "sum", name: "/sum", source: "builtin" } }
                  ]
                });
                await history.saveConversation("general", {
                  id: "conv-gen", kind: "chat", contextKey: "general",
                  title: "跨视频元信息命中", contextTitle: "", contextUrl: "",
                  isVideoContext: false, createdAt: 30, updatedAt: 150, contextRef: null,
                  messages: [{ role: "user", content: "你好" }]
                });
                return "";
            })()""")

            assertEquals(
                runtime.evaluate("""biliscriptCore.reader.history.listAllConversations("").then(JSON.stringify)"""),
                history.listConversations(null, "")
            )
            assertEquals(
                runtime.evaluate("""biliscriptCore.reader.history.listConversations("clip-a", "量子计算").then(JSON.stringify)"""),
                history.listConversations("clip-a", "量子计算")
            )
            assertEquals(
                runtime.evaluate("""biliscriptCore.reader.history.listConversations("clip-a", "secret词").then(JSON.stringify)"""),
                history.listConversations("clip-a", "secret词")
            )
            assertEquals(
                runtime.evaluate("""biliscriptCore.reader.history.listConversations("clip-a", "/sum").then(JSON.stringify)"""),
                history.listConversations("clip-a", "/sum")
            )
            assertEquals(
                runtime.evaluate("""biliscriptCore.reader.history.listAllConversations("元信息命中").then(JSON.stringify)"""),
                history.listConversations(null, "元信息命中")
            )

            assertTrue(runCatching { history.loadConversation("clip-a", " conv-think ") }.isFailure)
            assertEquals(
                JSONObject(runtime.evaluate("""biliscriptCore.reader.history.loadConversation("clip-a", "conv-think").then(JSON.stringify)""")).toString(),
                JSONObject(checkNotNull(history.loadConversation("clip-a", "conv-think"))).toString()
            )

            runtime.evaluate("""biliscriptCore.reader.history.begin({
                kind: "chat", clipKey: "clip-a", requestId: "req-1", conversationId: "conv-live",
                messages: [{ role: "user", content: "进行中的消息" }]
            }, { title: "B站视频A", url: "https://www.bilibili.com/video/BV1testA", isVideoContext: true }).then(() => "")""")
            val live = JSONObject(checkNotNull(history.loadConversation("clip-a", "conv-live")))
            assertEquals("conv-live", live.getString("id"))
            assertEquals("进行中的消息", live.getJSONArray("messages").getJSONObject(0).getString("content"))

            history.deleteConversation("clip-a", "conv-think")
            assertEquals(null, history.loadConversation("clip-a", "conv-think"))
            assertEquals(2, JSONArray(history.listConversations("clip-a", "")).length())
        }
    }

    @Test
    fun activeTopicsAreListedAndFinishingOneKeepsTheOtherClipLease() = withStorage { runtime ->
        runtime.evaluate("""(async () => {
            const begin = (id, content) => biliscriptCore.reader.history.beginGeneration({
                clipKey: "video", kind: "chat", requestId: id, conversationId: id,
                messages: [{id:"question", role:"user", content}]
            }, { isVideoContext: true, title: "测试视频" });
            await begin("topic-1", "第一个问题");
            await begin("topic-2", "第二个问题");
            return "";
        })()""")
        assertEquals(2, JSONArray(history.listConversations("video")).length())
        assertEquals("topic-2", JSONArray(history.listConversations("video", "第二个问题")).getJSONObject(0).getString("id"))
        history.deleteConversation("video", "topic-1")
        val result = runtime.evaluate("""biliscriptCore.reader.history.finish("video", "chat",
            {id:"reply", role:"assistant", content:"迟到的答案"}, undefined, undefined, "topic-1").then(JSON.stringify)""")
        assertEquals("null", result)
        assertEquals(null, history.loadConversation("video", "topic-1"))
        assertEquals(setOf("video"), active())
        runtime.evaluate("""biliscriptCore.reader.history.finish("video", "chat",
            {id:"reply", role:"assistant", content:"第二个答案"}, undefined, undefined, "topic-2").then(JSON.stringify)""")
        assertIdle()
        val saved = JSONObject(checkNotNull(history.loadConversation("video", "topic-2")))
        assertEquals("第二个答案", saved.getJSONArray("messages").getJSONObject(1).getString("content"))
    }

    @Test
    fun simultaneousGeneralQuestionsAppearOnceAndSurviveReverseCompletion() = withStorage { runtime ->
        runtime.evaluate("""(async () => {
            const begin = id => biliscriptCore.reader.history.beginGeneration({
                clipKey: "general", kind: "chat", requestId: id, conversationId: "general-main-stream", incremental: true,
                messages: [{id, segmentId:id, role:"user", content:id}]
            }, { isVideoContext: false });
            await begin("seg-a");
            await begin("seg-b");
            return "";
        })()""")
        fun contents(): List<String> {
            val row = JSONObject(checkNotNull(history.loadConversation("general", "general-main-stream")))
            val messages = row.getJSONArray("messages")
            return List(messages.length()) { messages.getJSONObject(it).getString("content") }
        }
        assertEquals(listOf("seg-a", "seg-b"), contents())
        assertEquals(2, JSONArray(history.listConversations("general")).getJSONObject(0).getInt("messageCount"))
        runtime.evaluate("""biliscriptCore.reader.history.finish("general", "chat",
            {id:"reply-b", role:"assistant", content:"B"}, undefined, undefined, "seg-b").then(JSON.stringify)""")
        assertEquals(listOf("seg-b", "B", "seg-a"), contents())
        runtime.evaluate("""biliscriptCore.reader.history.finish("general", "chat",
            {id:"reply-a", role:"assistant", content:"A"}, undefined, undefined, "seg-a").then(JSON.stringify)""")
        assertIdle()
        assertEquals(listOf("seg-b", "B", "seg-a", "A"), contents())
    }

    @Test
    fun nativePureHelpersMatchWorkerAndReleaseCheck() {
        withStorage { runtime ->
            val fileInput = """{"site":"bilibili","title":"测试/标题:含非法*字符","bvid":"BV1test","uploadDate":"2026-12-30","language":"zh-CN","extension":"srt","includeDateInFilename":true}"""
            assertEquals(
                runtime.evaluate("biliscriptCore.subtitleFileName(JSON.parse(__winterInput()))", fileInput),
                com.biliscript.mobile.core.subtitleFileNameFromJson(fileInput, "2026-12-31")
            )

            for (ext in listOf("srt", "vtt", "txt")) {
                val batchInput = """{"extension":"$ext","includeTimestampInBody":true,"maxTime":3725,"offset":0,"body":[{"from":1.25,"to":3.5,"content":"第一句 <tag> & 文本"},{"from":3661.0,"to":3665.2,"content":"第二句"}]}"""
                assertEquals(
                    runtime.evaluate("biliscriptCore.renderSubtitleBatch(JSON.parse(__winterInput()))", batchInput),
                    com.biliscript.mobile.core.renderSubtitleBatchFromJson(batchInput)
                )
            }

            val cardsJson = """{"title":"复习卡","deck":"线性代数 01","cards":[{"id":"c1","front":"A < B\tC","back":"第一行\n第二行","timestamp":65,"tags":["重点 概念"]}]}"""
            assertEquals(
                runtime.evaluate("JSON.stringify(biliscriptCore.buildAnkiExport(JSON.parse(__winterInput()), '视频标题'))", cardsJson),
                com.biliscript.mobile.core.buildAnkiExportJson(cardsJson, "视频标题")
            )

            val okText = "hello\r\nworld".toByteArray(Charsets.UTF_8)
            val okBase64 = android.util.Base64.encodeToString(okText, android.util.Base64.NO_WRAP)
            assertEquals(
                runtime.evaluate("""JSON.stringify(biliscriptCore.readTextAttachment("notes.md","",__winterInput(),0))""", okBase64),
                com.biliscript.mobile.core.readTextAttachmentJson("notes.md", "", okText, 0)
            )
            val pdfBytes = "%PDF-1.7\n".toByteArray(Charsets.US_ASCII)
            val pdfBase64 = android.util.Base64.encodeToString(pdfBytes, android.util.Base64.NO_WRAP)
            assertEquals(
                runtime.evaluate("""JSON.stringify(biliscriptCore.readTextAttachment("doc.pdf","application/pdf",__winterInput(),0))""", pdfBase64),
                com.biliscript.mobile.core.readTextAttachmentJson("doc.pdf", "application/pdf", pdfBytes, 0)
            )

            val releasesPayload = """[
                {"tag_name":"v2.1.0-beta.1","draft":false,"prerelease":true,"assets":[{"name":"app.apk","browser_download_url":"https://github.com/a.apk"}]},
                {"tag_name":"v2.0.0","name":"v2.0.0 - 重大更新","body":"第一段 **加粗** 说明\n\n## 升级方式\n忽略部分","published_at":"2026-12-30T10:00:00Z","html_url":"https://github.com/Edmund724/BiliScript/releases/tag/v2.0.0","draft":false,"prerelease":false,"assets":[{"name":"BiliScript-v2.0.0-Android.apk","browser_download_url":"https://github.com/Edmund724/BiliScript/releases/download/v2.0.0/BiliScript-v2.0.0-Android.apk"}]}
            ]"""
            val releaseJson = JSONObject(
                com.biliscript.mobile.core.evaluateGitHubReleasesJson(releasesPayload, "1.9.0", true).toJson()
            )
            assertTrue(releaseJson.getBoolean("ok"))
            assertEquals("update-available", releaseJson.getString("status"))
            val latest = releaseJson.getJSONObject("latest")
            assertEquals("2.0.0", latest.getString("version"))
            assertEquals("重大更新", latest.getString("title"))
            assertEquals("第一段 加粗 说明", latest.getString("summary"))
            assertEquals("2026-12-30", latest.getString("publishedDate"))
        }
    }
}
