import AVFoundation
import BiliScriptKit

enum AudioError: Error { case missingTrack, invalidBuffer, readFailed }

// QuickJS 每次只取约一秒 PCM。下载和 AVAsset 初始化在后台进行，停止时取消在途请求。
final class VideoAudio: AudioSource {
    private let lock = NSLock()
    private var opening: Task<Void, Never>?
    private var decoder: AudioDecoder?
    private var closed = false

    func open(urls: [String], completion: @escaping (KotlinBoolean) -> Void) {
        lock.withLock {
            opening = Task.detached { [self] in
                let result = try? await AudioDecoder.open(urls: urls)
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

final class AudioDecoder {
    private let media: ProgressiveAudioSource?
    private let reader: AVAssetReader
    private let output: AVAssetReaderTrackOutput

    private static func accepts(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil,
              let host = url.host?.lowercased(), host != "mcdn.bilivideo.cn",
              !host.hasSuffix(".mcdn.bilivideo.cn") else { return false }
        return [".bilivideo.com", ".bilivideo.cn", ".akamaized.net"].contains { host.hasSuffix($0) }
    }

    static func open(urls: [String]) async throws -> AudioDecoder {
        for candidate in urls {
            try Task.checkCancellation()
            guard let url = URL(string: candidate), accepts(url) else { continue }
            do {
                return try await AudioDecoder(source: url)
            } catch {
                try Task.checkCancellation()
            }
        }
        throw AudioError.readFailed
    }

    init(source: URL, configuration: URLSessionConfiguration = .ephemeral) async throws {
        let media = source.isFileURL ? nil : try ProgressiveAudioSource(url: source, configuration: configuration)
        self.media = media
        do {
            (reader, output) = try await withTaskCancellationHandler {
                try Task.checkCancellation()
                return try await Self.start(media?.asset() ?? AVURLAsset(url: source))
            } onCancel: {
                media?.close()
            }
        } catch {
            media?.close()
            throw error
        }
    }

    private static func start(_ asset: AVURLAsset) async throws -> (AVAssetReader, AVAssetReaderTrackOutput) {
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else {
            throw AudioError.missingTrack
        }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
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
        return (reader, output)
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

    func close() {
        media?.close()
        reader.cancelReading()
    }

    deinit { close() }
}
