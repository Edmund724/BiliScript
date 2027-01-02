import BiliScriptKit
import Foundation
import SQLite3
import XCTest

final class VideoConversationTests: XCTestCase {
    private let english = #"{"marks":[9.25],"turns":[{"question":"问题","at":9.25,"answer":"答复","toolMessages":[{"role":"user","id":"extra","content":"追问"}]}],"summaryAnchor":{"text":"旧摘要"},"transcriptMode":"full","danmakuDigest":{"totalRawCount":2},"other":"保留"}"#
    private let chinese = #"{"marks":[],"turns":[{"question":"中文提问","at":4,"answer":"中文回答"}]}"#

    private func addVideo(_ store: Library, clip: String) {
        XCTAssertNotNil(store.visit(clip: clip, title: "双语视频", author: "样本",
                                    url: "https://example.test/reader", coverUrl: ""))
    }

    private func record(_ store: Library, clip: String, track: String) throws -> [String: Any] {
        let row = try XCTUnwrap(store.read(clip: clip, track: track))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(row.utf8)) as? [String: Any])
    }

    private func json(_ data: String?) throws -> NSDictionary {
        let source = try XCTUnwrap(data)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(source.utf8)) as? NSDictionary)
    }

    func testDeletingOneTrackKeepsTheBookAndAllIndependentAssets() throws {
        let store = Library(inMemory: true)
        addVideo(store, clip: "part-1")
        store.select(clip: "part-1", track: "en", seconds: 9.25)
        store.cacheTranscription(clip: "part-1", data: "完成转写")
        store.saveChunk(clip: "part-1", key: "next", data: "未完成分片")
        XCTAssertTrue(store.saveTranslation(clip: "part-1", track: "en", target: "zh", data: "译文"))
        XCTAssertTrue(store.cacheOverview(clip: "part-1", track: "en", revision: "v1", data: "概览"))
        XCTAssertTrue(store.writeChatAssets(rows: #"[{"key":"ordinary","json":"{}"}]"#))
        XCTAssertTrue(store.save(clip: "part-1", track: "zh", data: chinese, preview: "中文提问", conversationChanged: true))
        XCTAssertTrue(store.save(clip: "part-1", track: "en", data: english, preview: "问题", conversationChanged: true))
        store.toggleFavorite(clip: "part-1")
        store.hideRecent(clip: "part-1")

        let original = try XCTUnwrap(store.listVideoConversations())
        XCTAssertEqual(original.count, 2)
        XCTAssertEqual(original.first { $0.track == "en" }?.messageCount, 3)
        XCTAssertTrue(store.deleteVideoConversation(clip: "part-1", track: "en"))
        let remaining = try XCTUnwrap(store.listVideoConversations())
        XCTAssertEqual(remaining.count, 1)
        XCTAssertEqual(remaining.first?.track, "zh")
        XCTAssertEqual(try json(store.read(clip: "part-1", track: "zh")), try json(chinese))
        let row = try record(store, clip: "part-1", track: "en")
        XCTAssertEqual(row["marks"] as? [Double], [9.25])
        XCTAssertEqual((row["turns"] as? [Any])?.count, 0)
        XCTAssertNil(row["summaryAnchor"])
        XCTAssertNil(row["transcriptMode"])
        XCTAssertNil(row["danmakuDigest"])
        XCTAssertEqual(row["other"] as? String, "保留")
        XCTAssertEqual(store.readChatAsset(key: "ordinary"), "{}")
        XCTAssertEqual(store.readTranscription(clip: "part-1"), "完成转写")
        XCTAssertEqual(store.readChunks(clip: "part-1"), ["未完成分片"])
        XCTAssertEqual(store.readTranslation(clip: "part-1", track: "en", target: "zh"), "译文")
        XCTAssertEqual(store.readOverview(clip: "part-1", track: "en", revision: "v1"), "概览")
        store.refresh()
        let item = try XCTUnwrap(store.videos.first)
        XCTAssertFalse(item.recent)
        XCTAssertTrue(item.favorite)
        XCTAssertEqual(item.conversationTrack, "zh")
        XCTAssertEqual(item.preview, "中文提问")
        let data = try XCTUnwrap(store.visit(clip: "part-1", title: "双语视频", author: "样本",
                                             url: "https://example.test/reader", coverUrl: ""))
        let positions = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(data.utf8)) as? [[String: Any]])
        XCTAssertEqual(positions.first?["seconds"] as? Double, 9.25)

        XCTAssertTrue(store.executeChat(sql: """
            CREATE TEMP TRIGGER reject_delete BEFORE DELETE ON videos
            BEGIN SELECT RAISE(ABORT, 'blocked'); END
            """, args: []))
        store.deleteVideo(clip: "part-1")
        XCTAssertNotNil(store.error)
        XCTAssertEqual(store.listVideoConversations()?.map(\.track), ["zh"])
        XCTAssertEqual(try json(store.read(clip: "part-1", track: "zh")), try json(chinese))
        XCTAssertEqual(store.readChunks(clip: "part-1"), ["未完成分片"])
        XCTAssertTrue(store.executeChat(sql: "DROP TRIGGER reject_delete", args: []))
        store.deleteVideo(clip: "part-1")
        XCTAssertTrue(store.videos.isEmpty)
        XCTAssertEqual(store.listVideoConversations()?.count, 0)
        XCTAssertTrue(store.readChunks(clip: "part-1").isEmpty)
        XCTAssertEqual(store.readChatAsset(key: "ordinary"), "{}")
    }

    func testOldNotesRemainReadableWhenTheConversationIndexCannotBeFilled() throws {
        try verifyUpgrade(index: "")
        try verifyUpgrade(index: """
            ALTER TABLE notes ADD COLUMN message_count INTEGER;
            UPDATE notes SET message_count=2 WHERE track='zh';
            CREATE INDEX notes_pending ON notes(message_count) WHERE message_count IS NULL;
            CREATE INDEX notes_history ON notes(updated DESC,clip,track) WHERE message_count IS NOT 0;
            CREATE TRIGGER reject_backfill BEFORE UPDATE OF message_count ON notes
            BEGIN SELECT RAISE(ABORT, 'read only'); END;
            """)
    }

    private func verifyUpgrade(index: String) throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(folder.appendingPathComponent("Library.sqlite").path, &database), SQLITE_OK)
        defer { sqlite3_close(database) }
        let opened = try XCTUnwrap(database)
        let general = #"""
            {"id":"lesson","kind":"chat","contextKey":"general","contextTitle":"","contextUrl":"","contextRef":null,
             "isVideoContext":false,"title":"通用提问","createdAt":1000,"updatedAt":2000,
             "summaryAnchor":{"coveredMessageCount":2,"coveredMessageIds":["old-user","old-answer"],"text":"前一轮摘要"},
             "messages":[{"id":"old-user","role":"user","content":"通用提问"},
                         {"id":"old-answer","role":"assistant","content":"答复📚"},
                         {"role":"user","content":"后续问题"},{"role":"assistant","content":"后续答复"}]}
            """#
        let quiz = #"{"old-answer:1":{"completed":true}}"#
        let key = "androidConversation:general:lesson"
        let main = "androidConversation:general:general-main-stream"
        let old = """
            CREATE TABLE videos (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, url TEXT NOT NULL,
                visited REAL NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 1
            );
            ALTER TABLE videos ADD COLUMN cover TEXT NOT NULL DEFAULT '';
            INSERT INTO videos VALUES ('video','双语','作者','https://example.test',1,0,1,'');
            CREATE TABLE general_chat_assets (id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL);
            INSERT INTO general_chat_assets VALUES ('\(key)','\(general)'),('quiz:\(key)','\(quiz)');
            CREATE TABLE notes (
                clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                body TEXT NOT NULL, preview TEXT NOT NULL, updated REAL NOT NULL, PRIMARY KEY(clip, track)
            );
            INSERT INTO notes VALUES
                ('video','zh','\(chinese)','中文提问',1),
                ('video','en','\(english)','',2),
                ('video','broken','{','损坏',3),
                ('video','empty','{"marks":[],"turns":[]}','',4),
                ('video','partial','{"turns":[1,"text",null]}','',5),
                ('video','legacy','{"turns":[{"question":"旧问题","answer":"旧回答","at":0}]}','旧问题',0.5);
            \(index)
            """
        XCTAssertEqual(sqlite3_exec(opened, old, nil, nil, nil), SQLITE_OK)
        let upgraded = Library(directory: folder)
        XCTAssertNil(upgraded.error)
        let migrated = try XCTUnwrap(upgraded.listVideoConversations())
        XCTAssertEqual(migrated.map(\.track), ["en", "zh", "legacy"])
        XCTAssertEqual(migrated.map(\.messageCount), [3, 2, 2])
        XCTAssertEqual(migrated.map(\.updated), [2, 1, 0.5])
        XCTAssertNil(upgraded.readChatAsset(key: key))
        XCTAssertNil(upgraded.readChatAsset(key: "quiz:\(key)"))
        XCTAssertEqual(try json(upgraded.readChatAsset(key: "quiz:\(main)")), try json(quiz))
        let stream = try json(upgraded.readChatAsset(key: main))
        let messages = try XCTUnwrap(stream["messages"] as? [[String: Any]])
        XCTAssertEqual(messages.compactMap { $0["content"] as? String }, ["通用提问", "答复📚", "后续问题", "后续答复"])
        XCTAssertEqual(messages.compactMap { $0["segmentId"] as? String }, Array(repeating: "lesson", count: 4))
        let ids = messages.compactMap { $0["id"] as? String }
        XCTAssertEqual(Array(ids.prefix(2)), ["old-user", "old-answer"])
        XCTAssertEqual(Set(ids).count, 4)
        XCTAssertFalse(ids.contains(""))
        XCTAssertEqual(upgraded.queryChat(sql: """
            SELECT segmentId, messageCount, json_extract(summaryAnchor,'$.text')
            FROM general_topics WHERE assetKey=?
            """, args: [main]), [["lesson", "4", "前一轮摘要"]])
        XCTAssertEqual(upgraded.queryChat(sql: """
            SELECT COUNT(*) FROM general_pending p JOIN general_stream m ON m.seq=p.seq WHERE m.segmentId=?
            """, args: ["lesson"]), [["4"]])
        XCTAssertEqual(try json(upgraded.read(clip: "video", track: "en")), try json(english))
        let legacy = try record(upgraded, clip: "video", track: "legacy")
        XCTAssertEqual(legacy["marks"] as? [Double], [])
        XCTAssertEqual((legacy["turns"] as? [[String: Any]])?.first?["question"] as? String, "旧问题")
        XCTAssertEqual(upgraded.queryChat(sql: """
            SELECT json_extract(body,'$.marks[0]'), json_type(body,'$.turns')
            FROM notes WHERE clip=? AND track=?
            """, args: ["video", "en"]), [["9.25", ""]])
        XCTAssertEqual(upgraded.queryChat(sql: """
            SELECT json_extract(body,'$.lastSegmentId'), json_type(body,'$.messages') FROM general_chat_assets WHERE id=?
            """, args: [main]), [["lesson", ""]])
        XCTAssertEqual(upgraded.queryChat(sql: """
            SELECT name FROM sqlite_master WHERE type='index' AND name IN ('notes_pending','notes_history')
            """, args: []), [])
        XCTAssertTrue(upgraded.save(clip: "video", track: "zh", data: english, preview: "新问题", conversationChanged: true))
        let reopened = Library(directory: folder)
        XCTAssertNil(reopened.error)
        let indexed = try XCTUnwrap(reopened.listVideoConversations())
        XCTAssertEqual(indexed.map(\.track), ["zh", "en", "legacy"])
        XCTAssertEqual(indexed.map(\.messageCount), [3, 3, 2])
        XCTAssertNil(reopened.readChatAsset(key: key))
        XCTAssertEqual(try json(reopened.readChatAsset(key: main)), stream)
        XCTAssertEqual(try json(reopened.read(clip: "video", track: "en")), try json(english))
        XCTAssertEqual(reopened.read(clip: "video", track: "broken"), "{")
    }

    func testLateWritesCannotRestoreDeletedTurnsAfterReopening() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let original = Library(directory: folder)
        addVideo(original, clip: "first")
        addVideo(original, clip: "other")
        XCTAssertTrue(original.save(clip: "first", track: "en", data: english, preview: "问题", conversationChanged: true))
        XCTAssertTrue(original.save(clip: "other", track: "en", data: english, preview: "问题", conversationChanged: true))
        let reopened = Library(directory: folder)
        XCTAssertEqual(reopened.listVideoConversations()?.count, 2)
        XCTAssertTrue(reopened.save(clip: "first", track: "en", data: english, preview: "更新", conversationChanged: true))
        XCTAssertTrue(reopened.deleteVideoConversation(clip: "first", track: "en"))
        XCTAssertFalse(original.save(clip: "first", track: "en", data: english, preview: "迟到", conversationChanged: true))
        XCTAssertFalse(original.save(clip: "first", track: "en", data: english, preview: "旧标记", conversationChanged: false))
        XCTAssertEqual(original.listVideoConversations()?.map(\.clip), ["other"])
        XCTAssertEqual(try json(original.read(clip: "other", track: "en")), try json(english))
        let fresh = Library(directory: folder)
        XCTAssertEqual(fresh.videos.first { $0.clip == "first" }?.preview, "")
        var row = try record(fresh, clip: "first", track: "en")
        XCTAssertNotNil(row["conversationEpoch"] as? String)
        let next: [String: Any] = ["question": "重开", "at": 4, "answer": "新答复"]
        row["turns"] = [next]
        let value = String(decoding: try JSONSerialization.data(withJSONObject: row), as: UTF8.self)
        XCTAssertTrue(fresh.save(clip: "first", track: "en", data: value, preview: "重开", conversationChanged: true))
        XCTAssertFalse(original.save(clip: "first", track: "en", data: english, preview: "迟到", conversationChanged: true))
        XCTAssertEqual(try json(reopened.read(clip: "first", track: "en")), try json(value))
        XCTAssertEqual(reopened.listVideoConversations()?.first { $0.clip == "first" }?.messageCount, 2)
        XCTAssertTrue(reopened.deleteVideoConversation(clip: "first", track: "en"))
        XCTAssertFalse(fresh.save(clip: "first", track: "en", data: value, preview: "重开", conversationChanged: true))
        XCTAssertFalse(reopened.deleteVideoConversation(clip: "first", track: "en"))
    }
}
