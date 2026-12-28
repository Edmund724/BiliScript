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
        XCTAssertEqual(store.read(clip: "part-1", track: "zh"), chinese)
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
    }

    func testOldNotesRemainReadableWhenTheConversationIndexCannotBeFilled() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(folder.appendingPathComponent("Library.sqlite").path, &database), SQLITE_OK)
        defer { sqlite3_close(database) }
        let opened = try XCTUnwrap(database)
        let old = """
            CREATE TABLE videos (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, url TEXT NOT NULL,
                visited REAL NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 1
            );
            INSERT INTO videos VALUES ('video','双语','作者','https://example.test',1,0,1);
            CREATE TABLE notes (
                clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                body TEXT NOT NULL, preview TEXT NOT NULL, updated REAL NOT NULL, PRIMARY KEY(clip, track)
            );
            INSERT INTO notes VALUES
                ('video','zh','\(chinese)','中文提问',1),
                ('video','en','\(english)','',2),
                ('video','broken','{','损坏',3),
                ('video','empty','{"marks":[],"turns":[]}','',4),
                ('video','partial','{"turns":[1,"text",null]}','',5);
            CREATE TRIGGER reject_backfill BEFORE UPDATE ON notes WHEN NEW.body=OLD.body
            BEGIN SELECT RAISE(ABORT, 'read only'); END;
            """
        XCTAssertEqual(sqlite3_exec(opened, old, nil, nil, nil), SQLITE_OK)
        let upgraded = Library(directory: folder)
        XCTAssertNil(upgraded.error)
        let fallback = try XCTUnwrap(upgraded.listVideoConversations())
        XCTAssertEqual(fallback.map(\.track), ["en", "zh"])
        XCTAssertEqual(fallback.map(\.messageCount), [3, 2])
        XCTAssertTrue(upgraded.save(clip: "video", track: "zh", data: english, preview: "新问题", conversationChanged: true))
        XCTAssertEqual(sqlite3_exec(opened, "DROP TRIGGER reject_backfill", nil, nil, nil), SQLITE_OK)
        let reopened = Library(directory: folder)
        let indexed = try XCTUnwrap(reopened.listVideoConversations())
        XCTAssertEqual(indexed.map(\.track), ["zh", "en"])
        XCTAssertEqual(indexed.map(\.messageCount), [3, 3])
        XCTAssertEqual(reopened.read(clip: "video", track: "en"), english)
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
        XCTAssertEqual(original.read(clip: "other", track: "en"), english)
        let fresh = Library(directory: folder)
        XCTAssertEqual(fresh.videos.first { $0.clip == "first" }?.preview, "")
        var row = try record(fresh, clip: "first", track: "en")
        XCTAssertNotNil(row["conversationEpoch"] as? String)
        let next: [String: Any] = ["question": "重开", "at": 4, "answer": "新答复"]
        row["turns"] = [next]
        let value = String(decoding: try JSONSerialization.data(withJSONObject: row), as: UTF8.self)
        XCTAssertTrue(fresh.save(clip: "first", track: "en", data: value, preview: "重开", conversationChanged: true))
        XCTAssertFalse(original.save(clip: "first", track: "en", data: english, preview: "迟到", conversationChanged: true))
        XCTAssertEqual(reopened.read(clip: "first", track: "en"), value)
        XCTAssertEqual(reopened.listVideoConversations()?.first { $0.clip == "first" }?.messageCount, 2)
        XCTAssertTrue(reopened.deleteVideoConversation(clip: "first", track: "en"))
        XCTAssertFalse(fresh.save(clip: "first", track: "en", data: value, preview: "重开", conversationChanged: true))
        XCTAssertFalse(reopened.deleteVideoConversation(clip: "first", track: "en"))
    }
}
