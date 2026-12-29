import BiliScriptKit
import SQLite3
import Foundation

// 只有主应用记录本机历史。直接分享和扩展内的临时对话不创建历史。
final class Library: NSObject, VideoArchive, VideoCachePort, TranscriptionCacheLimit, ShelfOverviewIndex, VideoConversationArchive, AppleCacheStore {
    private(set) var videos: [LibraryItem] = []
    var error: String?
    private var database: OpaquePointer?
    private let databaseLock = NSRecursiveLock()
    private var hasMessageCount = false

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
            let countColumn = "SELECT 1 FROM pragma_table_info('notes') WHERE name='message_count'"
            if (try? value(countColumn, [])) == nil {
                try? execute("ALTER TABLE notes ADD COLUMN message_count INTEGER")
            }
            hasMessageCount = (try? value(countColumn, [])) != nil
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

    private func execute(_ sql: String, _ params: [String] = [], row: ((OpaquePointer) -> Void)? = nil) throws {
        databaseLock.lock()
        defer { databaseLock.unlock() }
        var statement: OpaquePointer?
        guard let database, sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK,
              let statement else { throw DatabaseError.unavailable }
        defer { sqlite3_finalize(statement) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (offset, value) in params.enumerated() {
            guard sqlite3_bind_text(statement, Int32(offset + 1), value, -1, transient) == SQLITE_OK else {
                throw DatabaseError.unavailable
            }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: row?(statement)
            case SQLITE_DONE: return
            default: throw DatabaseError.unavailable
            }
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
        try? value("SELECT json_group_array(id) FROM general_chat_assets", [])
    }

    func readChatAsset(key: String) -> String? {
        do {
            return try value("SELECT body FROM general_chat_assets WHERE id=?", [key])
        } catch {
            // nil 表示未保存。返回无效 JSON 让 worker 中止操作，避免把读库失败当成新会话。
            return ""
        }
    }

    func writeChatAssets(rows: String) -> Bool {
        do {
            try execute("""
                INSERT OR REPLACE INTO general_chat_assets(id, body)
                SELECT json_extract(value,'$.key'), json_extract(value,'$.json') FROM json_each(?)
                """, [rows])
            return true
        } catch {
            return false
        }
    }

    func removeChatAssets(keys: String) -> Bool {
        do {
            try execute("DELETE FROM general_chat_assets WHERE id IN (SELECT value FROM json_each(?))", [keys])
            return true
        } catch {
            return false
        }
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
        do {
            return try value("SELECT body FROM notes WHERE clip=? AND track=?", [clip, track])
        } catch {
            // 非法记录会让阅读器只读，避免查询失败后覆盖已有笔记。
            return ""
        }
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

    private var invalidateMessageCount: String { hasMessageCount ? ", message_count=NULL" : "" }

    func save(clip: String, track: String, data: String, preview: String, conversationChanged: Bool) -> Bool {
        do {
            // 首次删除前两侧的版本均为空。旧会话即使在取消后完成保存，也不能覆盖后来的空对话。
            return try value("""
                INSERT INTO notes(clip, track, body, preview, updated) VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(clip, track) DO UPDATE SET body=excluded.body, preview=excluded.preview,
                    updated=CASE WHEN ?='1' THEN excluded.updated ELSE notes.updated END\(invalidateMessageCount)
                WHERE json_extract(notes.body,'$.conversationEpoch') IS json_extract(excluded.body,'$.conversationEpoch')
                RETURNING 1
                """, [clip, track, data, preview, String(Date().timeIntervalSince1970), conversationChanged ? "1" : "0"]) == "1"
        } catch {
            return false
        }
    }

    private static let messageCount = """
        (SELECT COALESCE(SUM(2 + COALESCE(json_array_length(turn.value, '$.toolMessages'), 0)), 0)
         FROM json_each(CASE WHEN json_valid(n.body) THEN n.body END, '$.turns') AS turn
         WHERE turn.type='object' AND typeof(turn.key)='integer')
        """

    // 旧库在后台首次打开历史时分批补数，给同一连接上的书架读写留出机会。
    private func indexConversations() throws {
        try execute("CREATE INDEX IF NOT EXISTS notes_pending ON notes(message_count) WHERE message_count IS NULL")
        try execute("CREATE INDEX IF NOT EXISTS notes_history ON notes(updated DESC,clip,track) WHERE message_count IS NOT 0")
        guard try value("SELECT 1 FROM notes WHERE message_count IS NULL LIMIT 1", []) != nil else { return }
        var cursor = Int64.min
        while true {
            var last = cursor
            try execute("""
                UPDATE notes AS n SET message_count=\(Self.messageCount)
                WHERE rowid IN (SELECT rowid FROM notes WHERE message_count IS NULL AND rowid>?
                                ORDER BY rowid LIMIT 64)
                RETURNING rowid
                """, [String(cursor)]) { last = max(last, sqlite3_column_int64($0, 0)) }
            guard last > cursor else { return }
            cursor = last
        }
    }

    func listVideoConversations() -> [VideoConversation]? {
        if hasMessageCount { try? indexConversations() }
        // 补数失败或补数后又有写入时，只现算未命中的记录。零条表示没有对话。
        let count = hasMessageCount ? "COALESCE(n.message_count, \(Self.messageCount))" : Self.messageCount
        let filter = hasMessageCount ? "AND n.message_count IS NOT 0" : ""
        do {
            var rows = [VideoConversation]()
            try execute("""
                SELECT n.clip, n.track, n.preview, n.updated, \(count)
                FROM notes n WHERE n.clip IS NOT NULL \(filter)
                ORDER BY n.updated DESC, n.clip, n.track
                """) { statement in
                let messages = sqlite3_column_int(statement, 4)
                guard messages > 0 else { return }
                func text(_ column: Int32) -> String { String(cString: sqlite3_column_text(statement, column)) }
                rows.append(VideoConversation(clip: text(0), track: text(1), preview: text(2),
                                              updated: sqlite3_column_double(statement, 3), messageCount: messages,
                                              matchedQuery: nil))
            }
            return rows
        } catch {
            return nil
        }
    }

    func deleteVideoConversation(clip: String, track: String) -> Bool {
        do {
            return try value("""
                UPDATE notes SET preview='',
                    body=json_set(json_remove(body,'$.summaryAnchor','$.transcriptMode','$.danmakuDigest'),
                                  '$.turns',json('[]'),'$.conversationEpoch',?)\(invalidateMessageCount)
                WHERE clip=? AND track=? AND json_type(body,'$.turns')='array'
                    AND json_array_length(body,'$.turns')>0 AND json_type(body,'$.marks')='array'
                RETURNING 1
                """, [UUID().uuidString, clip, track]) == "1"
        } catch {
            return false
        }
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
        try? execute("DELETE FROM transcription_chunks WHERE clip=?", [clip])
        edit("DELETE FROM videos WHERE id=?", clip: clip)
    }
}
