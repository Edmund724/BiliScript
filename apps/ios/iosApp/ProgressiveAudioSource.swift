import AVFoundation

// AVFoundation 和 URLSession 的回调在同一串行队列上访问文件、区间和待完成的请求。
final class ProgressiveAudioSource: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    private static let limit = 512 * 1024 * 1024
    private static let seekThreshold = 512 * 1024

    private let url: URL
    private let queue = DispatchQueue(label: "com.biliscript.audio.loader")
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

    init(url: URL, configuration: URLSessionConfiguration) throws {
        self.url = url
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        guard FileManager.default.createFile(atPath: path.path, contents: nil) else { throw AudioError.readFailed }
        // 打开后立即移除目录项，取消或进程退出时由系统回收临时音轨。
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
        let asset = AVURLAsset(url: URL(string: "biliscript-audio://track/\(UUID().uuidString).m4a")!)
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
        end = limit
        var request = URLRequest(url: url)
        request.setValue("https://www.bilibili.com/", forHTTPHeaderField: "Referer")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let last = limit.map { String($0 - 1) } ?? ""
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
            stop(AudioError.readFailed)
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
        case 206:
            guard let range, let total = Int(range.split(separator: "/").last ?? ""),
                  (1...Self.limit).contains(total), length == nil || length == total else { return false }
            let stop = end ?? total
            guard range == "bytes \(cursor)-\(stop - 1)/\(total)",
                  bytes < 0 || bytes == stop - cursor else { return false }
            length = total
            canSeek = true
        default:
            return false
        }
        end = end ?? length
        return true
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard dataTask === active else { return }
        guard data.count <= (end ?? Self.limit) - cursor else { return stop(AudioError.readFailed) }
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
        guard cursor > 0, end == nil || cursor == end else { return stop(AudioError.readFailed) }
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
                    info.contentType = "com.apple.m4a-audio"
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
        guard start >= 0, start <= length, request.requestedLength >= 0 else { throw AudioError.invalidBuffer }
        let stop = request.requestsAllDataToEndOfResource ? length : start + min(request.requestedLength, length - start)
        while request.currentOffset < stop {
            let offset = Int(request.currentOffset)
            guard offset >= start else { throw AudioError.invalidBuffer }
            guard let range = cached.rangeView.first(where: { $0.contains(offset) }) else { return offset }
            try file.seek(toOffset: UInt64(offset))
            let count = min(stop - offset, range.upperBound - offset, 128 * 1024)
            guard let data = try file.read(upToCount: count), !data.isEmpty else { throw AudioError.readFailed }
            request.respond(with: data)
            guard request.currentOffset > offset else { throw AudioError.invalidBuffer }
        }
        return nil
    }
}
