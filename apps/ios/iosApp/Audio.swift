import AVFoundation
import BiliScriptKit

private enum AudioError: Error { case missingTrack, invalidBuffer, readFailed }

private final class MediaDownload: NSObject, URLSessionDownloadDelegate {
    static let limit: Int64 = 512 * 1024 * 1024

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        if max(totalBytesWritten, totalBytesExpectedToWrite) > Self.limit { downloadTask.cancel() }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        // download(for:delegate:) 通过返回值交付文件。
    }

    static func accepts(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              let host = url.host?.lowercased(), host != "mcdn.bilivideo.cn",
              !host.hasSuffix(".mcdn.bilivideo.cn") else { return false }
        return [".bilivideo.com", ".bilivideo.cn", ".akamaized.net"].contains { host.hasSuffix($0) }
    }

    func decoder(urls: [String]) async throws -> AudioDecoder {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 600
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        for candidate in urls {
            try Task.checkCancellation()
            guard let url = URL(string: candidate), Self.accepts(url) else { continue }
            var request = URLRequest(url: url)
            request.setValue("https://www.bilibili.com/", forHTTPHeaderField: "Referer")
            do {
                let (temporary, response) = try await session.download(for: request, delegate: self)
                defer { try? FileManager.default.removeItem(at: temporary) }
                guard (response as? HTTPURLResponse)?.statusCode == 200,
                      let size = try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                      size > 0, size <= Self.limit else { continue }
                try Task.checkCancellation()
                let file = temporary.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".m4a")
                try FileManager.default.moveItem(at: temporary, to: file)
                do {
                    return try await AudioDecoder(source: file)
                } catch {
                    try? FileManager.default.removeItem(at: file)
                }
            } catch {
                try Task.checkCancellation()
            }
        }
        throw AudioError.readFailed
    }
}

// QuickJS 每次只取约一秒 PCM。下载和 AVAsset 初始化在后台进行，停止时取消在途请求。
final class VideoAudio: AudioSource {
    private let lock = NSLock()
    private var opening: Task<Void, Never>?
    private var decoder: AudioDecoder?
    private var closed = false

    func open(urls: [String], completion: @escaping (KotlinBoolean) -> Void) {
        lock.withLock {
            opening = Task.detached { [self] in
                let result = try? await MediaDownload().decoder(urls: urls)
                let ready = lock.withLock {
                    guard !closed else { return false }
                    decoder = result
                    return result != nil
                }
                completion(KotlinBoolean(bool: ready))
            }
            if closed { opening?.cancel() }
        }
    }

    func read() -> Data? {
        guard let current = lock.withLock({ decoder }) else { return nil }
        return try? current.read()
    }

    func close() {
        lock.withLock {
            closed = true
            opening?.cancel()
            opening = nil
            decoder?.close()
            decoder = nil
        }
    }
}

private final class AudioDecoder {
    private let source: URL
    private let reader: AVAssetReader
    private let output: AVAssetReaderTrackOutput

    init(source: URL) async throws {
        self.source = source
        let asset = AVURLAsset(url: source)
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
            throw AudioError.missingTrack
        }
        reader = try AVAssetReader(asset: asset)
        output = AVAssetReaderTrackOutput(track: track, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ])
        guard reader.canAdd(output) else { throw AudioError.readFailed }
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? AudioError.readFailed }
    }

    func read() throws -> Data {
        var pcm = Data()
        while pcm.count < 64000 {
            try Task.checkCancellation()
            if reader.status == .completed { break }
            guard let sample = output.copyNextSampleBuffer() else {
                guard reader.status == .completed else { throw reader.error ?? AudioError.readFailed }
                break
            }
            guard let block = CMSampleBufferGetDataBuffer(sample),
                  let format = CMSampleBufferGetFormatDescription(sample),
                  let audio = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee,
                  audio.mSampleRate == 16000, audio.mChannelsPerFrame == 1, audio.mBytesPerFrame == 4,
                  audio.mFormatFlags & kAudioFormatFlagIsFloat != 0 else { throw AudioError.invalidBuffer }
            let length = CMBlockBufferGetDataLength(block)
            guard length > 0, length % 4 == 0 else { throw AudioError.invalidBuffer }
            var chunk = Data(count: length)
            let status = chunk.withUnsafeMutableBytes { buffer in
                CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: buffer.baseAddress!)
            }
            guard status == noErr else { throw AudioError.invalidBuffer }
            pcm.append(chunk)
        }
        return pcm
    }

    func close() { reader.cancelReading() }
    deinit {
        close()
        try? FileManager.default.removeItem(at: source)
    }
}
