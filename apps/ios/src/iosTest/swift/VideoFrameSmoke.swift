import AVFoundation

private final class VideoFixtureProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        do {
            let url = request.url!
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
            let movie = try Data(contentsOf: file)
            guard request.value(forHTTPHeaderField: "Referer") == "https://www.bilibili.com/",
                  request.value(forHTTPHeaderField: "Cookie") == nil,
                  let range = request.value(forHTTPHeaderField: "Range"), range.hasPrefix("bytes=")
            else { throw URLError(.noPermissionsToReadFile) }
            let bounds = range.dropFirst(6).split(separator: "-")
            guard bounds.count == 2, let start = Int(bounds[0]), let last = Int(bounds[1]),
                  movie.indices.contains(start), last >= start, last - start < 512 * 1024
            else { throw URLError(.badURL) }
            let stop = min(last + 1, movie.count)
            let response = HTTPURLResponse(url: url, statusCode: 206, httpVersion: nil, headerFields: [
                "Content-Type": "video/mp4", "Content-Length": String(stop - start),
                "Content-Range": "bytes \(start)-\(stop - 1)/\(movie.count)"
            ])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: movie.subdata(in: start..<stop))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

@main
struct VideoFrameSmoke {
    private static func writeMovie(to file: URL) async throws {
        let writer = try AVAssetWriter(outputURL: file, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 64, AVVideoHeightKey: 64
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: 64, kCVPixelBufferHeightKey as String: 64
        ])
        writer.add(input)
        guard writer.startWriting() else { throw writer.error! }
        writer.startSession(atSourceTime: .zero)
        var frame: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &frame) == kCVReturnSuccess,
              let frame else { throw MediaError.invalidBuffer }
        CVPixelBufferLockBaseAddress(frame, [])
        memset(CVPixelBufferGetBaseAddress(frame)!, 255, CVPixelBufferGetDataSize(frame))
        CVPixelBufferUnlockBaseAddress(frame, [])
        guard adaptor.append(frame, withPresentationTime: .zero) else { throw MediaError.invalidBuffer }
        input.markAsFinished()
        writer.endSession(atSourceTime: CMTime(value: 1, timescale: 1))
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error! }

        // 在媒体数据和索引之间插入 1 MiB 的 free box，让读取索引必须另发 Range 请求。
        var movie = try Data(contentsOf: file)
        guard let index = movie.range(of: Data("moov".utf8)), let data = movie.range(of: Data("mdat".utf8)),
              index.lowerBound > data.upperBound else { throw MediaError.invalidBuffer }
        var padding = Data([0, 16, 0, 0]) + Data("free".utf8)
        padding.count = 1024 * 1024
        movie.insert(contentsOf: padding, at: index.lowerBound - 4)
        try movie.write(to: file)
    }

    static func main() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        defer { try? FileManager.default.removeItem(at: file) }
        try await writeMovie(to: file)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [VideoFixtureProtocol.self]
        let url = URL(string: "https://range.bilivideo.com/\(file.lastPathComponent)")!
        let media = try ProgressiveMediaSource(url: url, kind: .video, configuration: config)
        defer { media.close() }
        let generator = AVAssetImageGenerator(asset: media.asset())
        let frame = try await generator.image(at: .zero).image
        precondition(frame.width == 64 && frame.height == 64)
        print("PASS: AVFoundation extracted a video frame with Referer on every range request")
    }
}
