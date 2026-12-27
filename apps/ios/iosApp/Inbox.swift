import Foundation

struct InboxEntry: Codable, Identifiable, Hashable {
    let id: UUID
    let date: Date
    let link: String

    private static func videoPath(_ url: URLComponents) -> String? {
        let path = url.percentEncodedPath
        if path.wholeMatch(of: /\/(video\/(BV[A-Za-z0-9]{10}|av[1-9][0-9]*)|(bangumi|cheese)\/play\/(ep|ss)[1-9][0-9]*)\/?/) != nil {
            return path
        }
        // 稍后再看和播放列表必须指向一条已选视频。只保存该视频，丢弃列表及跟踪信息。
        guard path.wholeMatch(of: /\/(list\/(watchlater|ml[0-9]+|[0-9]+)|medialist\/play\/[^\/]+(\/[^\/]+)?|festival\/[^\/]+)\/?/) != nil
        else { return nil }
        func parameter(_ name: String) -> String? {
            url.queryItems?.first { $0.name == name }?.value?.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let selected = path.wholeMatch(of: /\/medialist\/play\/[^\/]+\/([^\/]+)\/?/)?.1
        if let selected, selected.wholeMatch(of: /BV[A-Za-z0-9]{10}/) != nil { return "/video/" + selected }
        if let bvid = parameter("bvid"), bvid.wholeMatch(of: /BV[A-Za-z0-9]{10}/) != nil { return "/video/" + bvid }
        if let selected, selected.wholeMatch(of: /[aA][vV][1-9][0-9]*/) != nil { return "/video/" + selected.lowercased() }
        for name in ["oid", "aid"] {
            if let aid = parameter(name), aid.wholeMatch(of: /[1-9][0-9]*/) != nil { return "/video/av" + aid }
        }
        return nil
    }

    // 分享文本可能含有标题、短链和跟踪参数。收件箱只留视频地址和分 P。
    static func videoLink(in text: String) -> String? {
        let input = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.wholeMatch(of: /BV[A-Za-z0-9]{10}|av[1-9][0-9]*/) != nil {
            return "https://www.bilibili.com/video/" + input
        }
        for match in input.matches(of: /https?:\/\/[^\s，。！？、【】《》）]+/) {
            let value = String(match.output).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)]>\"'"))
            guard let url = URLComponents(string: value), let host = url.host?.lowercased(),
                  url.user == nil, url.password == nil, url.port == nil else { continue }
            let path = url.percentEncodedPath
            if ["b23.tv", "bili2233.cn"].contains(host),
               path.wholeMatch(of: /\/[A-Za-z0-9_-]+\/?/) != nil {
                return "https://" + host + path
            }
            guard ["www.bilibili.com", "m.bilibili.com", "bilibili.com"].contains(host),
                  let video = videoPath(url)
            else { continue }
            var result = "https://www.bilibili.com" + video
            if let part = url.queryItems?.first(where: { $0.name == "p" }) {
                guard let value = part.value, let page = Int(value), page > 0 else { continue }
                result += "?p=\(page)"
            }
            return result
        }
        return nil
    }
}

struct Inbox {
    private let directory: URL

    init() throws {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "InboxGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw CocoaError(.fileNoSuchFile) }
        directory = container.appendingPathComponent("Inbox", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    private func file(for entry: InboxEntry) -> URL {
        directory.appendingPathComponent(entry.id.uuidString).appendingPathExtension("json")
    }

    // 每次分享独立提交，避免扩展和主应用同时更新同一份列表。
    func save(_ link: String) throws -> InboxEntry {
        let entry = InboxEntry(id: UUID(), date: Date(), link: link)
        try JSONEncoder().encode(entry).write(to: file(for: entry), options: .atomic)
        return entry
    }

    func entries() throws -> [InboxEntry] {
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        return files.filter { $0.pathExtension == "json" }.compactMap { url in
            guard let data = try? Data(contentsOf: url),
                  let item = try? JSONDecoder().decode(InboxEntry.self, from: data),
                  item.id.uuidString == url.deletingPathExtension().lastPathComponent,
                  InboxEntry.videoLink(in: item.link) == item.link else { return nil }
            return item
        }.sorted { $0.date > $1.date }
    }

    func remove(_ entry: InboxEntry) throws {
        try FileManager.default.removeItem(at: file(for: entry))
    }
}
