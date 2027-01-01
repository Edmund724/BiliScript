import BiliScriptKit
import SQLite3
import Foundation

// 只有主应用记录本机历史。直接分享和扩展内的临时对话不创建历史。
final class Library: NSObject, VideoArchive, VideoCachePort, TranscriptionCacheLimit, ShelfOverviewIndex,
                     VideoConversationArchive, AppleCacheStore, ChatSql, StoredChats {
    private(set) var videos: [LibraryItem] = []
    var error: String?
    private var database: OpaquePointer?
    private let databaseLock = NSRecursiveLock()
    var conversationStore: ChatStore { ChatStore(sql: self) }

    private static func databasePath(in customDirectory: URL?) throws -> String {
        let files = FileManager.default
        var directory = try customDirectory ?? files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                      appropriateFor: nil, create: true).appendingPathComponent("Reader")
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try directory.setResourceValues(resources)
        return directory.appendingPathComponent("Library.sqlite").path
    }

    init(directory customDirectory: URL? = nil, inMemory: Bool = false) {
        super.init()
        do {
            let path = inMemory ? ":memory:" : (try Self.databasePath(in: customDirectory))
            // 转写分片与普通对话在各自的 QuickJS 线程读写，书架仍在主线程。
            let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
            guard sqlite3_open_v2(path, &database, flags, nil) == SQLITE_OK else { throw DatabaseError.unavailable }
            try execute("PRAGMA foreign_keys = ON")
            try execute("""
                CREATE TABLE IF NOT EXISTS videos (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, url TEXT NOT NULL,
                    visited REAL NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 1
                )
                """)
            if try value("SELECT 1 FROM pragma_table_info('videos') WHERE name='cover'", []) == nil {
                try execute("ALTER TABLE videos ADD COLUMN cover TEXT NOT NULL DEFAULT ''")
            }
            if try value("SELECT 1 FROM pragma_table_info('videos') WHERE name='generation'", []) == nil {
                try execute("ALTER TABLE videos ADD COLUMN generation TEXT NOT NULL DEFAULT ''")
            }
            try execute("""
                CREATE TABLE IF NOT EXISTS derived_cache (
                    id TEXT PRIMARY KEY NOT NULL, clip TEXT REFERENCES videos(id) ON DELETE CASCADE,
                    metadata TEXT NOT NULL, body TEXT NOT NULL
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS general_chat_assets (
                    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS transcription_chunks (
                    id TEXT PRIMARY KEY, clip TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL
                )
                """)
            try execute("DELETE FROM transcription_chunks WHERE updated < unixepoch('now', '-7 days')")
            try? execute("""
                CREATE TABLE IF NOT EXISTS transcription_budget (
                    id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL CHECK(bytes>=0)
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS transcriptions (
                    clip TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE, body TEXT NOT NULL
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS positions (
                    clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                    seconds REAL NOT NULL, updated REAL NOT NULL, PRIMARY KEY(clip, track)
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS notes (
                    clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                    body TEXT NOT NULL, preview TEXT NOT NULL, updated REAL NOT NULL,
                    PRIMARY KEY(clip, track)
                )
                """)
            guard conversationStore.initialize() else { throw DatabaseError.unavailable }
            try execute("DROP INDEX IF EXISTS notes_pending")
            try execute("DROP INDEX IF EXISTS notes_history")
            try execute("""
                CREATE TABLE IF NOT EXISTS overviews (
                    clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                    revision TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(clip, track)
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS translations (
                    clip TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
                    track TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL,
                    PRIMARY KEY(clip, track, target)
                )
                """)
            refresh()
        } catch {
            self.error = "无法打开本机书架。"
        }
    }

    deinit { sqlite3_close(database) }

    private enum DatabaseError: Error { case unavailable }

    private func execute(_ sql: String, _ params: [String] = [], row: ((OpaquePointer) throws -> Void)? = nil) throws {
        databaseLock.lock()
        defer { databaseLock.unlock() }
        var statement: OpaquePointer?
        guard let database, sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK,
              let statement else { throw DatabaseError.unavailable }
        defer { sqlite3_finalize(statement) }
        guard Int(sqlite3_bind_parameter_count(statement)) == params.count else { throw DatabaseError.unavailable }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (offset, value) in params.enumerated() {
            guard let size = Int32(exactly: value.utf8.count),
                  sqlite3_bind_text(statement, Int32(offset + 1), value, size, transient) == SQLITE_OK else {
                throw DatabaseError.unavailable
            }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: try row?(statement)
            case SQLITE_DONE: return
            default: throw DatabaseError.unavailable
            }
        }
    }

    func queryChat(sql: String, args: [String]) -> [[String]]? {
        do {
            var rows = [[String]]()
            try execute(sql, args) { statement in
                let row = try (0..<sqlite3_column_count(statement)).map { column -> String in
                    if sqlite3_column_type(statement, column) == SQLITE_NULL { return "" }
                    guard let text = sqlite3_column_text(statement, column) else { throw DatabaseError.unavailable }
                    let bytes = UnsafeBufferPointer(start: text, count: Int(sqlite3_column_bytes(statement, column)))
                    guard let value = String(bytes: bytes, encoding: .utf8) else { throw DatabaseError.unavailable }
                    return value
                }
                rows.append(row)
            }
            return rows
        } catch {
            return nil
        }
    }

    func executeChat(sql: String, args: [String]) -> Bool {
        do {
            try execute(sql, args)
            return true
        } catch {
            return false
        }
    }

    func chatTransaction(operation: @escaping () -> KotlinBoolean) -> Bool {
        transaction {
            guard operation().boolValue else { throw DatabaseError.unavailable }
        }
    }

    private func value(_ sql: String, _ params: [String]) throws -> String? {
        var result: String?
        try execute(sql, params) { result = String(cString: sqlite3_column_text($0, 0)) }
        return result
    }

    // FULLMUTEX 只串行化单个 SQLite 调用。同一连接上的其他会话不能在事务中途插入写入。
    private func transaction(_ action: () throws -> Void) -> Bool {
        databaseLock.lock()
        defer { databaseLock.unlock() }
        do {
            try execute("BEGIN IMMEDIATE")
            do {
                try action()
                try execute("COMMIT")
                return true
            } catch {
                try? execute("ROLLBACK")
                return false
            }
        } catch {
            return false
        }
    }

    func sessionCache() -> AppleSessionCache { SessionCache(self) }

    private final class SessionCache: NSObject, AppleSessionCache {
        private let library: Library
        private var video: (clip: String, generation: String?)?

        init(_ library: Library) { self.library = library }

        func enterVideo(clip: String) {
            video = (clip, try? library.value("SELECT generation FROM videos WHERE id=?", [clip]))
        }

        func readDerived(key: String) -> String? {
            try? library.value("SELECT body FROM derived_cache WHERE id=?", [key])
        }

        func derivedMetadata() -> String? {
            try? library.value("SELECT json_group_array(json(metadata)) FROM derived_cache", [])
        }

        func updateDerived(rows: String, removed: String) -> Bool {
            library.transaction {
                if let video {
                    guard let generation = video.generation,
                          try library.value("SELECT generation FROM videos WHERE id=?", [video.clip]) == generation
                    else { return }
                }
                try library.execute("DELETE FROM derived_cache WHERE id IN (SELECT value FROM json_each(?))", [removed])
                try library.execute("""
                    INSERT OR REPLACE INTO derived_cache(id, clip, metadata, body)
                    SELECT json_extract(value,'$.key'), NULLIF(json_extract(value,'$.clipKey'),'general'),
                           json_remove(value,'$.json'), json_extract(value,'$.json')
                    FROM json_each(?) WHERE json_extract(value,'$.clipKey')=?
                    """, [rows, video?.clip ?? "general"])
            }
        }

        func touchDerived(key: String, nowMs: Int64) {
            let owner = video?.clip ?? "general"
            try? library.execute("""
                UPDATE derived_cache SET metadata=json_set(metadata, '$.lastUsedAtMs', CAST(?1 AS INTEGER))
                WHERE id=?2 AND json_extract(metadata,'$.lastUsedAtMs') < CAST(?1 AS INTEGER)
                  AND json_extract(metadata,'$.clipKey')=?3
                  AND (clip IS NULL OR EXISTS (SELECT 1 FROM videos WHERE id=?3 AND generation=?4))
                """, [String(nowMs), key, owner, video?.generation ?? ""])
        }
    }

    func chatAssetKeys() -> String? {
        conversationStore.chatAssetKeys()
    }

    func readChatAsset(key: String) -> String? {
        conversationStore.readChatAsset(key: key)
    }

    func writeChatAssets(rows: String) -> Bool {
        conversationStore.writeChatAssets(rows: rows)
    }

    func removeChatAssets(keys: String) -> Bool {
        conversationStore.removeChatAssets(keys: keys)
    }

    func visit(clip: String, title: String, author: String, url: String, coverUrl: String) -> String? {
        do {
            try execute("""
                INSERT INTO videos(id, title, author, url, cover, visited, generation)
                VALUES(?, ?, ?, ?, ?, ?, hex(randomblob(16)))
                ON CONFLICT(id) DO UPDATE SET title=excluded.title, author=excluded.author,
                    url=excluded.url, cover=excluded.cover, visited=excluded.visited, recent=1
                """, [clip, title, author, url, coverUrl, String(Date().timeIntervalSince1970)])
            return try value("""
                SELECT json_group_array(json_object('track',track,'seconds',seconds)) FROM
                    (SELECT track, seconds FROM positions WHERE clip=? ORDER BY updated DESC)
                """, [clip])
        } catch {
            self.error = "无法记录最近阅读。"
            return nil
        }
    }

    func videoCacheBytes() -> Int64 {
        guard let count = try? value("""
            SELECT (SELECT COALESCE(SUM(length(CAST(body AS BLOB))), 0) FROM transcription_chunks)
                 + (SELECT COALESCE(SUM(json_extract(metadata,'$.bytes')), 0) FROM derived_cache)
            """, []), let bytes = Int64(count) else { return -1 }
        return bytes
    }

    // 限额只属于本机书架。空表表示尚未授权按容量清理。
    func videoCacheLimitBytes() -> Int64 {
        guard let raw = try? value("SELECT COALESCE((SELECT bytes FROM transcription_budget WHERE id=1),0)", []),
              let bytes = Int64(raw) else { return -1 }
        return bytes
    }

    private static func trimChunks(protectActiveClip: Bool) -> String {
        let clip = protectActiveClip ? "?1" : "NULL"
        let budget = protectActiveClip ? "(SELECT NULLIF(bytes,0) FROM transcription_budget WHERE id=1)" : "NEW.bytes"
        return """
        DELETE FROM transcription_chunks WHERE rowid IN (
            SELECT item FROM (
                SELECT rowid AS item, clip, SUM(length(CAST(body AS BLOB))) OVER (
                    ORDER BY (clip IS \(clip)) DESC, updated DESC, rowid DESC
                ) AS retained
                FROM transcription_chunks
            ) WHERE clip IS NOT \(clip) AND retained > \(budget)
        )
        """
    }

    func setVideoCacheLimitBytes(bytes: Int64) -> Bool {
        guard bytes >= 0 else { return false }
        do {
            // 仅在确认设置时触发，限额与本次清理一起提交。失败不影响分片写入。
            try execute("""
                CREATE TEMP TRIGGER IF NOT EXISTS apply_chunk_limit AFTER INSERT ON main.transcription_budget
                WHEN NEW.bytes > 0 BEGIN
                    \(Self.trimChunks(protectActiveClip: false));
                END
                """)
            try execute("INSERT OR REPLACE INTO transcription_budget(id, bytes) VALUES (1, ?)", [String(bytes)])
            return true
        } catch {
            return false
        }
    }

    func clearVideoCache() -> Bool {
        transaction {
            try execute("DELETE FROM transcription_chunks")
            try execute("DELETE FROM derived_cache")
        }
    }

    // 直接分享时不创建书架记录，未入库的分片按七天期限清理。
    func readChunks(clip: String) -> [String] {
        var rows: [String] = []
        try? execute("SELECT body FROM transcription_chunks WHERE clip=?", [clip]) { statement in
            rows.append(String(cString: sqlite3_column_text(statement, 0)))
        }
        return rows
    }

    func saveChunk(clip: String, key: String, data: String) {
        do {
            try execute("""
                INSERT OR REPLACE INTO transcription_chunks(id, clip, body, updated) VALUES(?, ?, ?, unixepoch())
                """, [key, clip, data])
            guard videoCacheLimitBytes() > 0,
                  try value("SELECT 1 FROM transcription_chunks WHERE clip<>? LIMIT 1", [clip]) != nil else { return }
            // 正在转写的分 P 即使独自超额也要完整保留，等之后的其他任务再清理。
            try execute(Self.trimChunks(protectActiveClip: true), [clip])
        } catch {
            return
        }
    }

    func removeChunk(key: String) {
        try? execute("DELETE FROM transcription_chunks WHERE id=?", [key])
    }

    // 成稿依赖视频外键。对话读取链接不会更新最近伴读，也不覆盖用户已有的书架信息。
    func prepareChatTranscription(clip: String, title: String, author: String, url: String, coverUrl: String) -> Bool {
        do {
            try execute("""
                INSERT INTO videos(id, title, author, url, cover, visited, recent, generation)
                VALUES(?, ?, ?, ?, ?, 0, 0, hex(randomblob(16)))
                ON CONFLICT(id) DO NOTHING
                """, [clip, title, author, url, coverUrl])
            return true
        } catch {
            return false
        }
    }

    func readTranscription(clip: String) -> String? {
        try? value("SELECT body FROM transcriptions WHERE clip=?", [clip])
    }

    func cacheTranscription(clip: String, data: String) {
        do {
            try execute("""
                INSERT INTO transcriptions(clip, body) VALUES(?, ?)
                ON CONFLICT(clip) DO UPDATE SET body=excluded.body
                """, [clip, data])
            try? execute("DELETE FROM transcription_chunks WHERE clip=?", [clip])
        } catch {
            self.error = "转写字幕未能保存到书架。"
        }
    }

    func select(clip: String, track: String, seconds: Double) {
        do {
            try execute("""
                INSERT INTO positions(clip, track, seconds, updated) VALUES(?, ?, ?, ?)
                ON CONFLICT(clip, track) DO UPDATE SET seconds=excluded.seconds, updated=excluded.updated
                """, [clip, track, String(seconds), String(Date().timeIntervalSince1970)])
        } catch {
            self.error = "无法保存阅读进度。"
        }
    }

    func read(clip: String, track: String) -> String? {
        conversationStore.readVideo(clip: clip, track: track)
    }

    func readTranslation(clip: String, track: String, target: String) -> String? {
        try? value("SELECT body FROM translations WHERE clip=? AND track=? AND target=?", [clip, track, target])
    }

    func saveTranslation(clip: String, track: String, target: String, data: String) -> Bool {
        do {
            try execute("""
                INSERT INTO translations(clip, track, target, body) VALUES(?, ?, ?, ?)
                ON CONFLICT(clip, track, target) DO UPDATE SET body=excluded.body
                """, [clip, track, target, data])
            return true
        } catch {
            return false
        }
    }

    func readOverview(clip: String, track: String, revision: String) -> String? {
        try? value("SELECT body FROM overviews WHERE clip=? AND track=? AND revision=?", [clip, track, revision])
    }

    func cacheOverview(clip: String, track: String, revision: String, data: String) -> Bool {
        do {
            try execute("""
                INSERT INTO overviews(clip, track, revision, body) VALUES(?, ?, ?, ?)
                ON CONFLICT(clip, track) DO UPDATE SET revision=excluded.revision, body=excluded.body
                """, [clip, track, revision, data])
            return true
        } catch {
            return false
        }
    }

    func save(clip: String, track: String, data: String, preview: String, conversationChanged: Bool) -> Bool {
        conversationStore.saveVideo(clip: clip, track: track, data: data, preview: preview,
                                    conversationChanged: conversationChanged, updated: Date().timeIntervalSince1970)
    }

    func listVideoConversations() -> [VideoConversation]? {
        conversationStore.listVideoConversations()
    }

    func deleteVideoConversation(clip: String, track: String) -> Bool {
        conversationStore.deleteVideoConversation(clip: clip, track: track)
    }

    func clipsMatchingOverview(keyword: String) -> [String]? {
        guard !keyword.isEmpty else { return [] }
        do {
            var matches = Set<String>()
            // SQLite 内置 lower 只覆盖 ASCII。逐条匹配各字幕轨，避免将长总结常驻书架。
            try execute("""
                SELECT clip, CASE
                    WHEN NOT json_valid(body) THEN NULL
                    WHEN json_type(body, '$.summary') = 'text' THEN json_extract(body, '$.summary')
                END FROM overviews
                """) { statement in
                guard sqlite3_column_type(statement, 1) == SQLITE_TEXT,
                      let clip = sqlite3_column_text(statement, 0),
                      let summary = sqlite3_column_text(statement, 1) else { return }
                if String(cString: summary).range(of: keyword, options: [.caseInsensitive, .literal]) != nil {
                    matches.insert(String(cString: clip))
                }
            }
            return Array(matches)
        } catch {
            return nil
        }
    }

    func refresh() {
        do {
            var items = [LibraryItem]()
            try execute("""
                SELECT id, title, author, url, recent, favorite, COALESCE(n.preview,''), n.track, n.updated,
                    EXISTS (SELECT 1 FROM overviews o WHERE o.clip=v.id), v.cover
                FROM videos v LEFT JOIN notes n ON n.rowid=(
                    SELECT rowid FROM notes WHERE clip=v.id AND preview<>'' ORDER BY updated DESC LIMIT 1
                ) ORDER BY visited DESC
                """) { statement in
                    func text(_ column: Int32) -> String { String(cString: sqlite3_column_text(statement, column)) }
                    items.append(LibraryItem(clip: text(0), title: text(1), author: text(2), url: text(3),
                                              recent: sqlite3_column_int(statement, 4) != 0,
                                              favorite: sqlite3_column_int(statement, 5) != 0, preview: text(6),
                                              conversationTrack: sqlite3_column_type(statement, 7) == SQLITE_NULL ? nil : text(7),
                                              updated: sqlite3_column_double(statement, 8),
                                              hasOverview: sqlite3_column_int(statement, 9) != 0, coverUrl: text(10)))
                }
            videos = items
        } catch {
            self.error = "无法读取书架。"
        }
    }

    private func edit(_ sql: String, clip: String) {
        do {
            try execute(sql, [clip])
            refresh()
        } catch {
            self.error = "无法更新书架。"
        }
    }

    func toggleFavorite(clip: String) {
        edit("UPDATE videos SET favorite=1-favorite WHERE id=?", clip: clip)
    }

    func hideRecent(clip: String) {
        edit("UPDATE videos SET recent=0 WHERE id=?", clip: clip)
    }

    func deleteVideo(clip: String) {
        let deleted = transaction {
            guard conversationStore.clearClip(clip: clip) else { throw DatabaseError.unavailable }
            try execute("DELETE FROM transcription_chunks WHERE clip=?", [clip])
            try execute("DELETE FROM videos WHERE id=?", [clip])
        }
        guard deleted else {
            self.error = "无法删除视频及其对话，请重试。"
            return
        }
        refresh()
    }
}
