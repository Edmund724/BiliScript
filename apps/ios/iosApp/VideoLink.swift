import Foundation

enum VideoLink {
    private static func videoPath(_ url: URLComponents) -> String? {
        let path = url.percentEncodedPath
        if path.wholeMatch(of: /\/video\/[aA][vV][1-9][0-9]*\/?/) != nil { return path.lowercased() }
        if path.wholeMatch(of: /\/(video\/BV[A-Za-z0-9]{10}|(bangumi|cheese)\/play\/(ep|ss)[1-9][0-9]*)\/?/) != nil {
            return path
        }
        // 稍后再看和播放列表必须指向一条已选视频。只提取该视频，丢弃列表及跟踪信息。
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

    private static func standaloneID(in word: Substring) -> String? {
        let pattern = /(?:^|[^A-Za-z0-9.@=_-])(BV[A-Za-z0-9]{10}|[aA][vV][1-9][0-9]*)(?:\?p=([1-9][0-9]*))?(?![A-Za-z0-9?@])/
        guard let match = word.firstMatch(of: pattern),
              !word[..<match.1.startIndex].contains(where: { "\\@?#&=%".contains($0) })
        else { return nil }
        let id = match.1.hasPrefix("BV") ? String(match.1) : match.1.lowercased()
        var result = "https://www.bilibili.com/video/" + id
        if let page = match.2 {
            guard Int(page) != nil else { return nil }
            result += "?p=\(page)"
        }
        return result
    }

    // 链接优先于标题里的视频编号。带路径的词整体校验，不从被拒绝的网址中提取编号。
    static func extract(in text: String) -> String? {
        let words = text.split { $0.isWhitespace || "，。！？、【】《》）".contains($0) }
        for word in words where word.contains("/") {
            guard let match = word.firstMatch(of: /([A-Za-z][A-Za-z0-9+.-]*:\/\/|[A-Za-z0-9][A-Za-z0-9._-]*\/).+/),
                  !word[..<match.range.lowerBound].contains(where: { "./\\@?#&=%:".contains($0) })
            else { continue }
            let value = String(word[match.range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)]>\"'"))
            let address = match.1.hasSuffix("://") ? value : "https://" + value
            guard let url = URLComponents(string: address), let host = url.host?.lowercased(),
                  let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
                  url.user == nil, url.password == nil, url.port == nil,
                  address.lowercased().hasPrefix("\(scheme)://\(host)/") else { continue }
            let path = url.percentEncodedPath
            if ["b23.tv", "bili2233.cn"].contains(host),
               path.wholeMatch(of: /\/[A-Za-z0-9_-]+\/?/) != nil {
                return "https://" + host + path
            }
            let article = path.lowercased()
            if (host == "t.bilibili.com" && article.wholeMatch(of: /\/[1-9][0-9]*\/?/) != nil) ||
                (host == "www.bilibili.com" && article.wholeMatch(of: /\/(opus\/|read\/cv)[1-9][0-9]*\/?/) != nil) {
                return "https://" + host + article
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
        for word in text.split(whereSeparator: \.isWhitespace) where !word.contains("/") {
            if let video = standaloneID(in: word) { return video }
        }
        return nil
    }
}
