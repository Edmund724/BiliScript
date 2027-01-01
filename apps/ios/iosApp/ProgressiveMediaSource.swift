import AVFoundation

enum MediaError: Error { case missingTrack, invalidBuffer, readFailed }

// AVFoundation 和 URLSession 的回调在同一串行队列上访问文件、区间和待完成的请求。
final class ProgressiveMediaSource: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    enum Kind { case audio, video }
    private static let limit = 512 * 1024 * 1024
    private static let seekThreshold = 512 * 1024

    private let url: URL
    private let kind: Kind
    private let queue = DispatchQueue(label: "com.biliscript.media.loader")
    private let file: FileHandle
    private var session: URLSession?
    private var active: URLSessionDataTask?
    private var cursor = 0
    private var end: Int?
    private var length: Int?
    private var canSeek = false
    private var cached = IndexSet()
    private var pending: [AVAssetResourceLoadingRequest] = []
    private var failure: Error?

    private static func accepts(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              let host = url.host?.lowercased(), host != "mcdn.bilivideo.cn",
              !host.hasSuffix(".mcdn.bilivideo.cn") else { return false }
        return [".bilivideo.com", ".bilivideo.cn", ".akamaized.net"].contains { host.hasSuffix($0) }
    }

    init(url: URL, kind: Kind, configuration: URLSessionConfiguration) throws {
        guard Self.accepts(url) else { throw URLError(.unsupportedURL) }
        self.kind = kind
        self.url = url
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        guard FileManager.default.createFile(atPath: path.path, contents: nil) else { throw MediaError.readFailed }
        // 打开后立即移除目录项，取消或进程退出时由系统回收临时缓存。
        defer { try? FileManager.default.removeItem(at: path) }
        file = try FileHandle(forUpdating: path)
        super.init()
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 600
        let callbacks = OperationQueue()
        callbacks.maxConcurrentOperationCount = 1
        callbacks.underlyingQueue = queue
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: callbacks)
    }

    func asset() -> AVURLAsset {
        let suffix = kind == .video ? "mp4" : "m4a"
        let asset = AVURLAsset(url: URL(string: "biliscript-media://track/\(UUID().uuidString).\(suffix)")!)
        asset.resourceLoader.setDelegate(self, queue: queue)
        return asset
    }

    func close() {
        queue.async { self.stop(CancellationError()) }
    }

    private func stop(_ error: Error) {
        guard session != nil else { return }
        failure = error
        active = nil
        session?.invalidateAndCancel()
        session = nil
        try? file.close()
        for request in pending where !request.isCancelled && !request.isFinished {
            request.finishLoading(with: error)
        }
        pending.removeAll()
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                        shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        if let failure {
            request.finishLoading(with: failure)
            return true
        }
        pending.append(request)
        if length == nil && active == nil { fetch(from: 0, until: nil) }
        serve()
        return true
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
        pending.removeAll { $0 === request }
        serve()
    }

    private func fetch(from offset: Int, until limit: Int?) {
        active?.cancel()
        cursor = offset
        // 抽帧会反复跳读，限制每次预取，避免在等待解码时继续下载整段视频。
        let remaining = (limit ?? Int.max) - offset
        end = kind == .video ? offset + min(remaining, Self.seekThreshold) : limit
        var request = URLRequest(url: url)
        request.setValue("https://www.bilibili.com/", forHTTPHeaderField: "Referer")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let last = end.map { String($0 - 1) } ?? ""
        request.setValue("bytes=\(offset)-\(last)", forHTTPHeaderField: "Range")
        active = session?.dataTask(with: request)
        active?.resume()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard dataTask === active else { return completionHandler(.cancel) }
        guard let http = response as? HTTPURLResponse, accept(http) else {
            completionHandler(.cancel)
            stop(MediaError.readFailed)
            return
        }
        completionHandler(.allow)
        serve()
    }

    private func accept(_ response: HTTPURLResponse) -> Bool {
        let bytes = Int(response.expectedContentLength)
        guard bytes != 0, bytes <= Self.limit,
              (response.value(forHTTPHeaderField: "Content-Encoding") ?? "identity").lowercased() == "identity"
        else { return false }
        let range = response.value(forHTTPHeaderField: "Content-Range")?.lowercased()
        switch response.statusCode {
        case 200:
            guard length == nil, range == nil else { return false }
            // 无 Content-Length 的顺序响应要等到 EOF 才能向 AVFoundation 声明文件长度。
            if bytes > 0 { length = bytes }
            end = length
        case 206:
            guard let range, let total = Int(range.split(separator: "/").last ?? ""),
                  total > cursor, kind == .video || total <= Self.limit,
                  length == nil || length == total else { return false }
            let stop = min(end ?? total, total)
            guard range == "bytes \(cursor)-\(stop - 1)/\(total)",
                  bytes < 0 || bytes == stop - cursor else { return false }
            length = total
            end = stop
            canSeek = true
        default:
            return false
        }
        return true
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard dataTask === active else { return }
        guard data.count <= (end ?? Self.limit) - cursor, data.count <= Self.limit - cached.count
        else { return stop(MediaError.readFailed) }
        do {
            try file.seek(toOffset: UInt64(cursor))
            try file.write(contentsOf: data)
            cached.insert(integersIn: cursor..<(cursor + data.count))
            cursor += data.count
            serve()
        } catch { stop(error) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard task === active else { return }
        active = nil
        if let error { return stop(error) }
        guard cursor > 0, end == nil || cursor == end else { return stop(MediaError.readFailed) }
        if length == nil { length = cursor }
        serve()
    }

    private func serve() {
        guard failure == nil, let length else { return }
        pending.removeAll { $0.isCancelled || $0.isFinished }
        do {
            // 新的索引跳读优先。先满足所有缓存命中，再为第一个缺口决定是否换连接。
            var missing: Int?
            for request in pending.reversed() {
                if let info = request.contentInformationRequest {
                    info.contentType = kind == .video ? "public.mpeg-4" : "com.apple.m4a-audio"
                    info.contentLength = Int64(length)
                    info.isByteRangeAccessSupported = true
                }
                if let data = request.dataRequest, let offset = try respond(to: data, length: length) {
                    if missing == nil { missing = offset }
                } else {
                    request.finishLoading()
                }
            }
            guard canSeek, let missing else { return }
            if active != nil, missing >= cursor, missing < (end ?? length),
               missing - cursor <= Self.seekThreshold { return }
            let next = cached.integerGreaterThanOrEqualTo(missing) ?? length
            fetch(from: missing, until: next)
        } catch { stop(error) }
    }

    private func respond(to request: AVAssetResourceLoadingDataRequest, length: Int) throws -> Int? {
        let start = Int(request.requestedOffset)
        guard start >= 0, start <= length, request.requestedLength >= 0 else { throw MediaError.invalidBuffer }
        let stop = request.requestsAllDataToEndOfResource ? length : start + min(request.requestedLength, length - start)
        while request.currentOffset < stop {
            let offset = Int(request.currentOffset)
            guard offset >= start else { throw MediaError.invalidBuffer }
            guard let range = cached.rangeView.first(where: { $0.contains(offset) }) else { return offset }
            try file.seek(toOffset: UInt64(offset))
            let count = min(stop - offset, range.upperBound - offset, 128 * 1024)
            guard let data = try file.read(upToCount: count), !data.isEmpty else { throw MediaError.readFailed }
            request.respond(with: data)
            guard request.currentOffset > offset else { throw MediaError.invalidBuffer }
        }
        return nil
    }
}
