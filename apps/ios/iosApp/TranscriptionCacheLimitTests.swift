import BiliScriptKit
import Foundation
import SQLite3
import XCTest

final class TranscriptionCacheLimitTests: XCTestCase {
    func testConfirmedLimitKeepsNewerChunksAndAllFinishedReadingDataAcrossRestart() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = Library(directory: folder)
        XCTAssertNotNil(store.visit(clip: "book", title: "视频", author: "测试", url: "https://example.test", coverUrl: ""))
        store.toggleFavorite(clip: "book")
        store.cacheTranscription(clip: "book", data: "完整字幕")
        XCTAssertTrue(store.saveTranslation(clip: "book", track: "zh", target: "en", data: "译文"))
        XCTAssertTrue(store.cacheOverview(clip: "book", track: "zh", revision: "r1", data: "总结"))
        let notes = #"{"turns":[{"question":"问","answer":"答","at":1}],"marks":[1]}"#
        XCTAssertTrue(store.save(clip: "book", track: "zh", data: notes, preview: "问", conversationChanged: true))
        store.saveChunk(clip: "p1", key: "first", data: "旧")
        store.saveChunk(clip: "p2", key: "second", data: "新")
        store.saveChunk(clip: "p3", key: "third", data: "📚")
        XCTAssertEqual(store.videoCacheLimitBytes(), 0)
        XCTAssertFalse(store.setVideoCacheLimitBytes(bytes: -1))
        XCTAssertEqual(store.videoCacheBytes(), 10)
        XCTAssertTrue(store.setVideoCacheLimitBytes(bytes: 7))
        let reopened = Library(directory: folder)
        XCTAssertEqual(reopened.videoCacheLimitBytes(), 7)
        XCTAssertEqual(reopened.videoCacheBytes(), 7)
        XCTAssertTrue(reopened.readChunks(clip: "p1").isEmpty)
        XCTAssertEqual(reopened.readChunks(clip: "p2"), ["新"])
        XCTAssertEqual(reopened.readChunks(clip: "p3"), ["📚"])
        XCTAssertEqual(reopened.videos.first?.favorite, true)
        XCTAssertEqual(reopened.readTranscription(clip: "book"), "完整字幕")
        XCTAssertEqual(reopened.readTranslation(clip: "book", track: "zh", target: "en"), "译文")
        XCTAssertEqual(reopened.readOverview(clip: "book", track: "zh", revision: "r1"), "总结")
        let restored = try XCTUnwrap(reopened.read(clip: "book", track: "zh"))
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(restored.utf8)) as? NSDictionary)
        XCTAssertEqual(actual, try XCTUnwrap(JSONSerialization.jsonObject(with: Data(notes.utf8)) as? NSDictionary))
        XCTAssertTrue(reopened.setVideoCacheLimitBytes(bytes: 0))
        reopened.saveChunk(clip: "p4", key: "fourth", data: "保留")
        XCTAssertEqual(reopened.videoCacheBytes(), 13)
    }

    func testCurrentClipSurvivesOverBudgetUntilAnotherClipStartsWriting() {
        let store = Library(inMemory: true)
        XCTAssertTrue(store.setVideoCacheLimitBytes(bytes: 4))
        store.saveChunk(clip: "old", key: "old", data: "旧")
        store.saveChunk(clip: "current", key: "start", data: "甲")
        store.saveChunk(clip: "current", key: "end", data: "乙")
        XCTAssertTrue(store.readChunks(clip: "old").isEmpty)
        XCTAssertEqual(Set(store.readChunks(clip: "current")), ["甲", "乙"])
        XCTAssertEqual(store.videoCacheBytes(), 6)
        store.saveChunk(clip: "next", key: "next", data: "📚")
        XCTAssertTrue(store.readChunks(clip: "current").isEmpty)
        XCTAssertEqual(store.readChunks(clip: "next"), ["📚"])
        XCTAssertEqual(store.videoCacheBytes(), 4)
    }

    func testFailedCleanupRestoresThePreviousLimitAndChunks() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = Library(directory: folder)
        store.saveChunk(clip: "p1", key: "one", data: "first")
        store.saveChunk(clip: "p2", key: "two", data: "second")
        XCTAssertTrue(store.setVideoCacheLimitBytes(bytes: 20))
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(folder.appendingPathComponent("Library.sqlite").path, &database), SQLITE_OK)
        defer { sqlite3_close(database) }
        let opened = try XCTUnwrap(database)
        let block = """
            CREATE TRIGGER keep_chunks BEFORE DELETE ON transcription_chunks
            BEGIN SELECT RAISE(ABORT, 'read only'); END;
            """
        XCTAssertEqual(sqlite3_exec(opened, block, nil, nil, nil), SQLITE_OK)
        XCTAssertFalse(store.setVideoCacheLimitBytes(bytes: 6))
        XCTAssertEqual(store.videoCacheLimitBytes(), 20)
        XCTAssertEqual(store.videoCacheBytes(), 11)
        XCTAssertEqual(store.readChunks(clip: "p1"), ["first"])
        XCTAssertEqual(store.readChunks(clip: "p2"), ["second"])
    }
}
