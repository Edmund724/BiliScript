import BiliScriptKit
import SQLite3
import SwiftUI

struct LibraryVideo: Identifiable {
    let id: String
    let title: String
    let author: String
    let url: String
    let recent: Bool
    let favorite: Bool
    let preview: String
    let conversationTrack: String?
    let updated: Double
}

// 只有主应用进入阅读页时才记录。直接分享和扩展内的临时对话不创建历史。
final class Library: NSObject, ObservableObject, ReadingArchive, TranscriptionArchive {
    @Published private(set) var videos: [LibraryVideo] = []
    @Published var error: String?
    private var database: OpaquePointer?

    override init() {
        super.init()
        do {
            let files = FileManager.default
            var directory = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                          appropriateFor: nil, create: true).appendingPathComponent("Reader")
            try files.createDirectory(at: directory, withIntermediateDirectories: true)
            var resources = URLResourceValues()
            resources.isExcludedFromBackup = true
            try directory.setResourceValues(resources)
            let path = directory.appendingPathComponent("Library.sqlite").path
            // 分片读写在 QuickJS 线程，书架仍在主线程。
            let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
            guard sqlite3_open_v2(path, &database, flags, nil) == SQLITE_OK else { throw DatabaseError.unavailable }
            try execute("PRAGMA foreign_keys = ON")
            try execute("""
                CREATE TABLE IF NOT EXISTS videos (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, url TEXT NOT NULL,
                    visited REAL NOT NULL, favorite INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 1
                )
                """)
            try execute("""
                CREATE TABLE IF NOT EXISTS transcription_chunks (
                    id TEXT PRIMARY KEY, clip TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL
                )
                """)
            try execute("DELETE FROM transcription_chunks WHERE updated < unixepoch('-7 days')")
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
            try execute("""
                CREATE TABLE IF NOT EXISTS overviews (
                    clip TEXT REFERENCES videos(id) ON DELETE CASCADE, track TEXT NOT NULL,
                    revision TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(clip, track)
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

    func visit(clip: String, title: String, author: String, url: String) -> String? {
        do {
            try execute("""
                INSERT INTO videos(id, title, author, url, visited) VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title, author=excluded.author,
                    url=excluded.url, visited=excluded.visited, recent=1
                """, [clip, title, author, url, String(Date().timeIntervalSince1970)])
            return try value("""
                SELECT json_group_array(json_object('track',track,'seconds',seconds)) FROM
                    (SELECT track, seconds FROM positions WHERE clip=? ORDER BY updated DESC)
                """, [clip])
        } catch {
            self.error = "无法记录最近阅读。"
            return nil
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
        try? execute("""
            INSERT OR REPLACE INTO transcription_chunks(id, clip, body, updated) VALUES(?, ?, ?, unixepoch())
            """, [key, clip, data])
    }

    func removeChunk(key: String) {
        try? execute("DELETE FROM transcription_chunks WHERE id=?", [key])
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
        do {
            try execute("""
                INSERT INTO notes(clip, track, body, preview, updated) VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(clip, track) DO UPDATE SET body=excluded.body, preview=excluded.preview,
                    updated=CASE WHEN ?='1' THEN excluded.updated ELSE notes.updated END
                """, [clip, track, data, preview, String(Date().timeIntervalSince1970), conversationChanged ? "1" : "0"])
            return true
        } catch {
            return false
        }
    }

    func refresh() {
        do {
            var items = [LibraryVideo]()
            try execute("""
                SELECT id, title, author, url, recent, favorite, COALESCE(n.preview,''), n.track, n.updated
                FROM videos v LEFT JOIN notes n ON n.rowid=(
                    SELECT rowid FROM notes WHERE clip=v.id AND preview<>'' ORDER BY updated DESC LIMIT 1
                ) ORDER BY visited DESC
                """) { statement in
                    func text(_ column: Int32) -> String { String(cString: sqlite3_column_text(statement, column)) }
                    items.append(LibraryVideo(id: text(0), title: text(1), author: text(2), url: text(3),
                                              recent: sqlite3_column_int(statement, 4) != 0,
                                              favorite: sqlite3_column_int(statement, 5) != 0, preview: text(6),
                                              conversationTrack: sqlite3_column_type(statement, 7) == SQLITE_NULL ? nil : text(7),
                                              updated: sqlite3_column_double(statement, 8)))
                }
            videos = items
        } catch {
            self.error = "无法读取书架。"
        }
    }

    private func edit(_ sql: String, video: LibraryVideo) {
        do {
            try execute(sql, [video.id])
            refresh()
        } catch {
            self.error = "无法更新书架。"
        }
    }

    func toggle(_ video: LibraryVideo) {
        edit("UPDATE videos SET favorite=1-favorite WHERE id=?", video: video)
    }

    func hide(_ video: LibraryVideo) {
        edit("UPDATE videos SET recent=0 WHERE id=?", video: video)
    }

    func delete(_ video: LibraryVideo) {
        try? execute("DELETE FROM transcription_chunks WHERE clip=?", [video.id])
        edit("DELETE FROM videos WHERE id=?", video: video)
    }
}

struct LibraryList: View {
    @ObservedObject var library: Library
    let open: (LibraryVideo, String?) -> Void
    @State private var tab = 0
    @State private var query = ""
    @State private var removing: LibraryVideo?

    private var filtered: [LibraryVideo] {
        let items = library.videos.filter { video in
            let included = tab == 0 ? video.recent : (tab == 1 ? video.favorite : !video.preview.isEmpty)
            return included && (query.isEmpty || [video.title, video.author, video.url, video.preview]
                .contains { $0.localizedCaseInsensitiveContains(query) })
        }
        return tab == 2 ? items.sorted { $0.updated > $1.updated } : items
    }

    var body: some View {
        VStack(spacing: 10) {
            Picker("书架", selection: $tab) {
                Text("最近阅读").tag(0)
                Text("收藏").tag(1)
                Text("对话").tag(2)
            }.pickerStyle(.segmented)
            TextField("搜索标题、UP 主或最近提问", text: $query)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("library-search")
            if let error = library.error { Text(error).foregroundStyle(.red) }
            if filtered.isEmpty {
                Text(query.isEmpty ? ["暂无阅读记录", "暂无收藏", "暂无对话"][tab] : "没有匹配的视频")
                    .foregroundStyle(.secondary).padding()
                Spacer()
            } else {
                List(filtered) { video in
                    HStack {
                        Button { open(video, tab == 2 ? video.conversationTrack : nil) } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(video.title).lineLimit(2)
                                Text(tab == 2 ? video.preview : video.author).font(.subheadline)
                                    .foregroundStyle(.secondary).lineLimit(1)
                            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }
                        Button { library.toggle(video) } label: {
                            Image(systemName: video.favorite ? "star.fill" : "star")
                                .foregroundStyle(video.favorite ? Color.orange : Color.secondary)
                                .frame(width: 44, height: 44)
                        }.accessibilityLabel(video.favorite ? "取消收藏" : "收藏视频")
                    }
                    .buttonStyle(.plain)
                    .listRowInsets(EdgeInsets(top: 10, leading: 0, bottom: 10, trailing: 0))
                    .swipeActions(allowsFullSwipe: false) {
                        Button("删除", role: .destructive) { removing = video }
                        if tab == 0 { Button("移出最近") { library.hide(video) }.tint(.gray) }
                    }
                }
                .listStyle(.plain)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .alert("删除该视频的阅读进度、标记和所有对话？", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), presenting: removing) { video in
            Button("删除", role: .destructive) { library.delete(video) }
            Button("取消", role: .cancel) {}
        }
    }
}
