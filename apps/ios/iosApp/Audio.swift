import AVFoundation
import BiliScriptKit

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
    private let media: ProgressiveMediaSource?
    private let reader: AVAssetReader
    private let output: AVAssetReaderTrackOutput

    static func open(urls: [String]) async throws -> AudioDecoder {
        for candidate in urls {
            try Task.checkCancellation()
            guard let url = URL(string: candidate), !url.isFileURL else { continue }
            do {
                return try await AudioDecoder(source: url)
            } catch {
                try Task.checkCancellation()
            }
        }
        throw MediaError.readFailed
    }

    init(source: URL, configuration: URLSessionConfiguration = .ephemeral) async throws {
        let media = source.isFileURL ? nil : try ProgressiveMediaSource(url: source, kind: .audio, configuration: configuration)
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
            throw MediaError.missingTrack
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
        guard reader.canAdd(output) else { throw MediaError.readFailed }
        reader.add(output)
        guard reader.startReading() else { throw reader.error ?? MediaError.readFailed }
        return (reader, output)
    }

    func read() throws -> Data {
        var pcm = Data()
        while pcm.count < 64000 {
            try Task.checkCancellation()
            if reader.status == .completed { break }
            guard let sample = output.copyNextSampleBuffer() else {
                guard reader.status == .completed else { throw reader.error ?? MediaError.readFailed }
                break
            }
            guard let block = CMSampleBufferGetDataBuffer(sample),
                  let format = CMSampleBufferGetFormatDescription(sample),
                  let audio = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee,
                  audio.mSampleRate == 16000, audio.mChannelsPerFrame == 1, audio.mBytesPerFrame == 4,
                  audio.mFormatFlags & kAudioFormatFlagIsFloat != 0 else { throw MediaError.invalidBuffer }
            let length = CMBlockBufferGetDataLength(block)
            guard length > 0, length % 4 == 0 else { throw MediaError.invalidBuffer }
            var chunk = Data(count: length)
            let status = chunk.withUnsafeMutableBytes { buffer in
                CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: buffer.baseAddress!)
            }
            guard status == noErr else { throw MediaError.invalidBuffer }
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
