import AVFoundation
import BiliScriptKit
import CoreGraphics
import Foundation
import SQLite3
import XCTest

private extension CGRect {
    var hasLandscapeSize: Bool { width > height }
}

private final class AudioFixtureProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        do {
            let url = try XCTUnwrap(request.url)
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
            let bytes = try Data(contentsOf: file)
            let status = url.host == "range.bilivideo.com" ? 206 : 200
            var headers = ["Content-Type": "audio/mp4", "Content-Length": String(bytes.count)]
            if status == 206 { headers["Content-Range"] = "bytes 0-\(bytes.count - 1)/\(bytes.count)" }
            let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=0-")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Referer"), "https://www.bilibili.com/")
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: bytes.prefix(32))
            client?.urlProtocol(self, didLoad: bytes.dropFirst(32))
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
}

final class ReaderTests: XCTestCase {
    @MainActor private lazy var app: XCUIApplication = {
        let application = XCUIApplication()
        application.launchArguments = ["-onboardingCompleted", "YES"]
        return application
    }()

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func lookup(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    @MainActor
    private func element(_ identifier: String) -> XCUIElement {
        let view = lookup(identifier)
        XCTAssertTrue(view.waitForExistence(timeout: 30), "找不到 \(identifier)")
        return view
    }

    @MainActor
    private func stopAndRetryEnglishReply() {
        element("stop").tap()
        let retry = element("retry-0")
        retry.tap()
        XCTAssertTrue(retry.waitForNonExistence(timeout: 10))
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("EN-5"))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "answer-1").firstMatch.exists)
    }

    private func hasVisibleContent(_ image: CGImage) -> Bool {
        // 只看中间一半宽度，排除横屏黑边、系统状态栏和底部手势条。
        var pixels = [UInt8](repeating: 0, count: 96 * 128)
        let rendered = pixels.withUnsafeMutableBytes { data -> Bool in
            guard let context = CGContext(
                data: data.baseAddress, width: 96, height: 128, bitsPerComponent: 8, bytesPerRow: 96,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: -48, y: -24, width: 192, height: 176))
            return true
        }
        return rendered && pixels.min() != pixels.max()
    }

    @MainActor
    private func capture(
        _ name: String, wide: Bool = false, snapshot: XCUIScreenshot? = nil,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        // 横屏时按应用边界截取可能沿用旋转前的宽度，导致右侧栏变黑。
        let screenshot = wide ? XCUIScreen.main.screenshot() : (snapshot ?? app.screenshot())
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if wide, let image = screenshot.image.cgImage {
            XCTAssertGreaterThan(screenshot.image.size.width, screenshot.image.size.height, file: file, line: line)
            XCTAssertTrue(hasBothPanes(image), "横屏截图「\(name)」有一侧被截断。", file: file, line: line)
        }
        XCTAssertTrue(screenshot.image.cgImage.map(hasVisibleContent) == true,
                      "截图「\(name)」主体为空，请检查窗口是否被遮挡。", file: file, line: line)
    }

    private func hasBothPanes(_ image: CGImage) -> Bool {
        var pixels = [UInt8](repeating: 0, count: 80 * 80)
        let drawn = pixels.withUnsafeMutableBytes { data -> Bool in
            guard let context = CGContext(
                data: data.baseAddress, width: 80, height: 80, bitsPerComponent: 8, bytesPerRow: 80,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: 80, height: 80))
            return true
        }
        // 截屏可能使用 EXIF 表示方向，在原始像素的长边两端分别检查画布。
        func containsContent(_ band: Range<Int>) -> Bool {
            band.contains { position in
                (16..<64).contains { cross in
                    let index = image.width > image.height ? cross * 80 + position : position * 80 + cross
                    return pixels[index] > 0
                }
            }
        }
        return drawn && containsContent(7..<15) && containsContent(65..<73)
    }

    private func writeAudioFixture(to url: URL) throws {
        let file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 48000.0,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: 128000
        ])
        defer { file.close() }
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 24000))
        buffer.frameLength = buffer.frameCapacity
        let channels = try XCTUnwrap(buffer.floatChannelData)
        for index in 0..<2 {
            let channel = channels[index]
            channel.initialize(repeating: 0, count: Int(buffer.frameLength))
            channel.advanced(by: 3000).update(repeating: 0.25, count: 480)
        }
        try file.write(from: buffer)
    }

    func testLocalStereoAudioDecodesToMonoPCM() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        defer { try? FileManager.default.removeItem(at: source) }
        try writeAudioFixture(to: source)
        let decoder = try await AudioDecoder(source: source)
        defer { decoder.close() }
        let data = try decoder.read()
        let samples = data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        // 0.5 秒、16 kHz 单声道，允许 AAC 帧填充。
        XCTAssertLessThan(abs(samples.count - 8000), 1500)
        XCTAssertTrue(samples.allSatisfy(\.isFinite))
        XCTAssertTrue(samples.contains { abs($0) > 0.01 })
        XCTAssertTrue(try decoder.read().isEmpty)
    }

    func testRangeAndSequentialAudioMatchLocalPCM() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        defer { try? FileManager.default.removeItem(at: file) }
        try writeAudioFixture(to: file)
        let local = try await AudioDecoder(source: file)
        defer { local.close() }
        let expected = try local.read()
        XCTAssertFalse(expected.isEmpty)

        func check(_ host: String) async throws {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [AudioFixtureProtocol.self]
            let url = try XCTUnwrap(URL(string: "https://\(host).bilivideo.com/\(file.lastPathComponent)"))
            let decoder = try await AudioDecoder(source: url, configuration: config)
            defer { decoder.close() }
            XCTAssertEqual(try decoder.read(), expected)
            XCTAssertTrue(try decoder.read().isEmpty)
        }
        try await check("range")
        try await check("sequential")
    }

    private func ageOneChunk(in directory: URL) throws {
        var database: OpaquePointer?
        let path = directory.appendingPathComponent("Library.sqlite").path
        let status = sqlite3_open_v2(path, &database, SQLITE_OPEN_READWRITE, nil)
        defer { sqlite3_close(database) }
        XCTAssertEqual(status, SQLITE_OK)
        let opened = try XCTUnwrap(database)
        let sql = "UPDATE transcription_chunks SET updated=unixepoch()-8*86400 WHERE id='old'"
        XCTAssertEqual(sqlite3_exec(opened, sql, nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_changes(opened), 1)
    }

    func testTranscriptionCacheSurvivesRestartAndExpiresOnlyOldChunks() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let first = Library(directory: folder)
        XCTAssertNil(first.error)
        first.saveChunk(clip: "p1", key: "old", data: "过期分片")
        first.saveChunk(clip: "p1", key: "pending", data: "续传分片")
        first.saveChunk(clip: "p2", key: "other", data: "其他分 P")
        first.cacheTranscription(clip: "p1", data: "还没有书架记录")
        XCTAssertNotNil(first.error)
        XCTAssertTrue(first.videos.isEmpty)
        XCTAssertEqual(first.readChunks(clip: "p1").count, 2)
        try ageOneChunk(in: folder)

        let resumed = Library(directory: folder)
        XCTAssertNil(resumed.error)
        XCTAssertEqual(resumed.readChunks(clip: "p1"), ["续传分片"])
        _ = resumed.visit(clip: "p1", title: "离线样本", author: "测试", url: "https://example.test/1", coverUrl: "")
        resumed.cacheTranscription(clip: "p1", data: "完整字幕")
        XCTAssertTrue(resumed.readChunks(clip: "p1").isEmpty)
        XCTAssertEqual(resumed.readChunks(clip: "p2"), ["其他分 P"])

        let reopened = Library(directory: folder)
        XCTAssertEqual(reopened.readTranscription(clip: "p1"), "完整字幕")
        reopened.deleteVideo(clip: "p1")
        XCTAssertNil(reopened.readTranscription(clip: "p1"))
        XCTAssertEqual(reopened.readChunks(clip: "p2"), ["其他分 P"])
    }

    func testChatTranscriptionCanBeReusedWithoutCreatingARecentVisit() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let first = Library(directory: folder)
        let url = "https://example.test/1"
        XCTAssertTrue(first.prepareChatTranscription(clip: "p1", title: "样本", author: "测试", url: url, coverUrl: ""))
        first.cacheTranscription(clip: "p1", data: "转写成稿")
        let resumed = Library(directory: folder)
        XCTAssertEqual(resumed.readTranscription(clip: "p1"), "转写成稿")
        XCTAssertNil(resumed.readTranscription(clip: "p2"))
        XCTAssertEqual(resumed.videos.first?.recent, false)
        _ = resumed.visit(clip: "p1", title: "伴读", author: "测试", url: url, coverUrl: "")
        XCTAssertTrue(resumed.prepareChatTranscription(clip: "p1", title: "样本", author: "测试", url: url, coverUrl: ""))
        resumed.refresh()
        XCTAssertEqual(resumed.videos.first?.recent, true)
        XCTAssertEqual(resumed.videos.first?.title, "伴读")
        resumed.deleteVideo(clip: "p1")
        resumed.cacheTranscription(clip: "p1", data: "迟到的成稿")
        XCTAssertNil(resumed.readTranscription(clip: "p1"))
    }

    func testReopenRestoresRecentWithOverviewButDeletedChatsStayDeleted() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let original = Library(directory: folder)
        let url = "https://example.test/reader"
        let cover = "https://i0.hdslb.com/bfs/archive/offline-sample.jpg"
        _ = original.visit(clip: "part-1", title: "阅读样本", author: "测试", url: url, coverUrl: cover)
        original.select(clip: "part-1", track: "en", seconds: 9.25)
        let overview = #"{"summary":"英文轨 Searchable","chapters":[]}"#
        XCTAssertTrue(original.cacheOverview(clip: "part-1", track: "en", revision: "v1", data: overview))
        let chinese = #"{"summary":"中文轨 searchable","chapters":[]}"#
        XCTAssertTrue(original.cacheOverview(clip: "part-1", track: "zh", revision: "v2", data: chinese))
        let notes = #"{"turns":[{"question":"英文追问","at":9.25,"answer":"答复","stopped":false}],"marks":[]}"#
        XCTAssertTrue(original.save(clip: "part-1", track: "en", data: notes, preview: "英文追问", conversationChanged: true))
        XCTAssertTrue(original.saveTranslation(clip: "part-1", track: "en", target: "zh", data: "译文初稿"))
        XCTAssertTrue(original.saveTranslation(clip: "part-1", track: "en", target: "ja", data: "別の訳文"))
        XCTAssertTrue(original.saveTranslation(clip: "part-1", track: "en", target: "zh", data: "译文更新"))
        original.toggleFavorite(clip: "part-1")
        original.hideRecent(clip: "part-1")
        let hidden = try XCTUnwrap(original.videos.first)
        XCTAssertFalse(hidden.recent)
        XCTAssertTrue(hidden.favorite)
        XCTAssertTrue(hidden.hasOverview)

        let library = Library(directory: folder)
        XCTAssertEqual(library.videos.first?.coverUrl, cover)
        XCTAssertEqual(library.clipsMatchingOverview(keyword: "中文轨"), ["part-1"])
        XCTAssertEqual(library.clipsMatchingOverview(keyword: "SEARCHABLE"), ["part-1"])
        XCTAssertEqual(library.clipsMatchingOverview(keyword: "英文追问"), [])
        XCTAssertEqual(library.readTranslation(clip: "part-1", track: "en", target: "zh"), "译文更新")
        XCTAssertEqual(library.readTranslation(clip: "part-1", track: "en", target: "ja"), "別の訳文")
        XCTAssertNil(library.readTranslation(clip: "part-1", track: "fr", target: "zh"))
        let data = try XCTUnwrap(library.visit(clip: "part-1", title: "阅读样本", author: "测试", url: url, coverUrl: cover))
        let positions = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(data.utf8)) as? [[String: Any]])
        XCTAssertEqual(positions.first?["seconds"] as? Double, 9.25)
        library.refresh()
        let reopened = try XCTUnwrap(library.videos.first)
        XCTAssertTrue(reopened.recent)
        XCTAssertTrue(reopened.favorite)
        XCTAssertTrue(reopened.hasOverview)
        XCTAssertEqual(reopened.conversationTrack, "en")
        XCTAssertEqual(reopened.preview, "英文追问")
        library.deleteVideo(clip: "part-1")
        XCTAssertFalse(original.save(clip: "part-1", track: "en", data: notes, preview: "后台完成", conversationChanged: true))
        XCTAssertFalse(original.cacheOverview(clip: "part-1", track: "en", revision: "v2", data: overview))
        original.refresh()
        XCTAssertTrue(original.videos.isEmpty)
        XCTAssertNil(original.read(clip: "part-1", track: "en"))
        XCTAssertNil(original.readTranslation(clip: "part-1", track: "en", target: "zh"))
        XCTAssertNil(original.readTranslation(clip: "part-1", track: "en", target: "ja"))
        XCTAssertFalse(original.saveTranslation(clip: "part-1", track: "en", target: "zh", data: "后台旧任务"))
        XCTAssertNil(original.readOverview(clip: "part-1", track: "en", revision: "v1"))
        XCTAssertEqual(original.clipsMatchingOverview(keyword: "SEARCHABLE"), [])
    }

    func testDerivedCacheSurvivesRestartAndRejectsWritesToRecreatedVideo() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let library = Library(directory: folder)
        let video = library.sessionCache()
        let link = "https://example.test/reader"
        let chapter = #"[{"key":"chapters","clipKey":"p1","family":"analysis","bytes":4,"updatedAtMs":1,"lastUsedAtMs":2,"json":"[42]"}]"#
        let general = #"[{"key":"index","clipKey":"general","family":"index","bytes":2,"updatedAtMs":1,"lastUsedAtMs":2,"json":"{}"}]"#
        XCTAssertNotNil(library.visit(clip: "p1", title: "样本", author: "测试", url: link, coverUrl: ""))
        video.enterVideo(clip: "p1")
        XCTAssertTrue(video.updateDerived(rows: chapter, removed: "[]"))
        video.touchDerived(key: "chapters", nowMs: 10)
        video.touchDerived(key: "chapters", nowMs: 3)
        library.hideRecent(clip: "p1")

        let restarted = Library(directory: folder)
        let current = restarted.sessionCache()
        let metadata = try XCTUnwrap(current.derivedMetadata())
        let rows = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(metadata.utf8)) as? [[String: Any]])
        XCTAssertEqual(rows.first?["lastUsedAtMs"] as? Int, 10)
        XCTAssertNil(rows.first?["json"])
        XCTAssertEqual(current.readDerived(key: "chapters"), "[42]")
        XCTAssertTrue(current.updateDerived(rows: general, removed: "[]"))
        XCTAssertEqual(restarted.videoCacheBytes(), 6)
        XCTAssertFalse(video.updateDerived(rows: #"[{"clipKey":"p1"}]"#, removed: #"["index"]"#))
        XCTAssertEqual(current.readDerived(key: "index"), "{}")
        restarted.deleteVideo(clip: "p1")
        XCTAssertNil(current.readDerived(key: "chapters"))
        XCTAssertNotNil(restarted.visit(clip: "p1", title: "新样本", author: "测试", url: link, coverUrl: ""))
        XCTAssertTrue(video.updateDerived(rows: chapter, removed: #"["index"]"#))
        XCTAssertNil(current.readDerived(key: "chapters"))
        XCTAssertEqual(current.readDerived(key: "index"), "{}")
        let fresh = restarted.sessionCache()
        fresh.enterVideo(clip: "p1")
        XCTAssertTrue(fresh.updateDerived(rows: chapter, removed: #"["index"]"#))
        video.touchDerived(key: "chapters", nowMs: 40)
        let after = try XCTUnwrap(fresh.derivedMetadata())
        let updated = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(after.utf8)) as? [[String: Any]])
        XCTAssertEqual(updated.first?["lastUsedAtMs"] as? Int, 2)
        XCTAssertTrue(restarted.clearVideoCache())
        XCTAssertEqual(restarted.videoCacheBytes(), 0)
        restarted.refresh()
        XCTAssertEqual(restarted.videos.first?.title, "新样本")
    }

    func testGeneralChatAssetsStaySeparateFromTheVideoLibrary() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let original = Library(directory: folder)
        XCTAssertNil(original.error)
        let record = #"{"kind":"chat","title":"普通提问📚","isVideoContext":false}"#
        let rows = [["key": "a", "json": record], ["key": "b", "json": "{}"]]
        let encoded = try JSONSerialization.data(withJSONObject: rows)
        XCTAssertTrue(original.writeChatAssets(rows: String(decoding: encoded, as: UTF8.self)))
        XCTAssertTrue(original.videos.isEmpty)
        _ = original.visit(clip: "a", title: "视频", author: "测试", url: "https://example.test/reader", coverUrl: "")
        let restarted = Library(directory: folder)
        XCTAssertEqual(restarted.readChatAsset(key: "a"), record)
        XCTAssertFalse(restarted.writeChatAssets(rows: #"[{"key":"a","json":"partial"},{"json":"invalid"}]"#))
        restarted.deleteVideo(clip: "a")
        XCTAssertEqual(restarted.readChatAsset(key: "a"), record)
        XCTAssertTrue(restarted.removeChatAssets(keys: #"["a"]"#))
        XCTAssertNil(original.readChatAsset(key: "a"))
        XCTAssertEqual(original.chatAssetKeys(), #"["b"]"#)
        XCTAssertEqual(original.readChatAsset(key: "b"), "{}")
    }

    func testSharedArticleLinks() {
        let dynamicURL = "https://t.bilibili.com/1234567890123456789"
        XCTAssertEqual(VideoLink.extract(in: "【av42】 " + dynamicURL + "?share=1#reply"), dynamicURL)
        XCTAssertEqual(VideoLink.extract(in: "www.bilibili.com/opus/456。"), "https://www.bilibili.com/opus/456")
        XCTAssertEqual(VideoLink.extract(in: "https://www.bilibili.com/read/cv789?p=3"), "https://www.bilibili.com/read/cv789")
        XCTAssertNil(VideoLink.extract(in: "https://t.bilibili.com.example.org/42"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com/opus/42/post"))
        XCTAssertNil(VideoLink.extract(in: "https://t.bilibili.com/opus/42"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com/read/cv0"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com/read/cv42@other"))
    }

    func testSharedVideoLinks() {
        let direct = "https://www.bilibili.com/video/BV1qW4y1a7fU?p=2"
        let watchLater = "https://www.bilibili.com/list/watchlater?bvid=BV1qW4y1a7fU&p=2&share_source=copy"
        XCTAssertEqual(VideoLink.extract(in: direct), direct)
        XCTAssertEqual(VideoLink.extract(in: "【视频】 " + watchLater), direct)
        XCTAssertEqual(VideoLink.extract(in: "视频 https://b23.tv/xyz。"), "https://b23.tv/xyz")
        XCTAssertEqual(VideoLink.extract(in: "【av42】-哔哩哔哩 https://b23.tv/abc。"), "https://b23.tv/abc")
        XCTAssertEqual(VideoLink.extract(in: "见 bili2233.cn/x，点开"), "https://bili2233.cn/x")
        XCTAssertEqual(VideoLink.extract(in: "视频BV1qW4y1a7fU在这里"), "https://www.bilibili.com/video/BV1qW4y1a7fU")
        XCTAssertEqual(VideoLink.extract(in: "看 BV1qW4y1a7fU?p=2"), direct)
        XCTAssertEqual(VideoLink.extract(in: "试试 AV42。"), "https://www.bilibili.com/video/av42")
        XCTAssertEqual(VideoLink.extract(in: "av42?p=2"), "https://www.bilibili.com/video/av42?p=2")
        XCTAssertEqual(VideoLink.extract(in: "番剧 www.bilibili.com/bangumi/play/ss1"), "https://www.bilibili.com/bangumi/play/ss1")
        XCTAssertEqual(VideoLink.extract(in: "看 m.bilibili.com/video/AV42?p=3"), "https://www.bilibili.com/video/av42?p=3")
        XCTAssertNil(VideoLink.extract(in: "xBV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "BV1qW4y1a7fU1"))
        XCTAssertNil(VideoLink.extract(in: "av42?p=0"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com@example.org/video/BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "https://user:pass@www.bilibili.com/video/BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com:443/video/BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "www.bilibili.com.example.org/video/BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "https://example.org/watch?title=视频BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "https://example.org/?next=https://b23.tv/example"))
        XCTAssertNil(VideoLink.extract(in: "https://example.org/#BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "https://example.org/【BV1qW4y1a7fU】"))
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com:/video/BV1qW4y1a7fU"))
        XCTAssertNil(VideoLink.extract(in: "ftp://b23.tv/xyz"))
        XCTAssertNil(VideoLink.extract(in: ".b23.tv/xyz"))
        XCTAssertNil(VideoLink.extract(in: "user@b23.tv/xyz"))
        XCTAssertEqual(VideoLink.extract(in: "https://example.org/ignore，" + direct), direct)
        XCTAssertNil(VideoLink.extract(in: "https://example.org/video/BV1qW4y1a7fU"))
    }

    @MainActor
    private func finishModelEditing() {
        let keyboard = app.keyboards.firstMatch
        let dismiss = lookup("model-dismiss-keyboard")
        if keyboard.exists || dismiss.exists {
            XCTAssertTrue(dismiss.wait(for: \.isHittable, toEqual: true, timeout: 10))
            dismiss.tap()
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        }
    }

    @MainActor
    private func reachableAction(_ identifier: String, above footer: XCUIElement? = nil) -> XCUIElement {
        let button = lookup(identifier)
        let viewport = app.frame
        var previous = CGRect.null
        func aligned() -> Bool {
            guard button.exists else {
                previous = .null
                return false
            }
            let frame = button.frame
            defer { previous = frame }
            // Compose 还在滚动时，辅助功能树中可能已有控件但尚无有效点击位置。
            guard !frame.isEmpty, viewport.contains(frame), frame == previous else { return false }
            if let footer, frame.maxY > footer.frame.minY { return false }
            return button.isHittable
        }
        func waitForAlignment(_ timeout: TimeInterval) -> Bool {
            previous = .null
            let stable = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in aligned() }, object: button)
            return XCTWaiter.wait(for: [stable], timeout: timeout) == .completed
        }
        for _ in 0..<4 {
            if waitForAlignment(4) { return button }
            // 整屏滑动可能让同一个输入框在顶部和底部之间反复越过可视区。
            let distance = previous.isEmpty ? 0.45 : (previous.midY - viewport.midY) / viewport.height
            let half = min(0.45, max(-0.45, distance)) / 2
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5 + half))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5 - half))
            start.press(forDuration: 0, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.15)
        }
        let ready = waitForAlignment(15)
        if !ready { capture("操作不可见-\(identifier)") }
        XCTAssertTrue(ready, "操作无法点击：\(identifier)")
        return button
    }

    @MainActor
    private func modelDeleteButton() -> XCUIElement {
        reachableAction("model-delete", above: element("provider_save_button"))
    }

    @MainActor
    private func fillProviderField(_ identifier: String, _ value: String) {
        let field = reachableAction(identifier)
        field.tap()
        XCTAssertTrue(lookup("model-dismiss-keyboard").waitForExistence(timeout: 10))
        field.typeText(value)
        finishModelEditing()
    }

    // XCTest 会把 typeText 的参数原样写入活动日志。测试只需要一条非空凭据。
    @MainActor
    private func fillTestCredential() {
        reachableAction("model-key").tap()
        let key = app.keyboards.keys.matching(NSPredicate(format: "label MATCHES '[A-Za-z0-9]'")).firstMatch
        XCTAssertTrue(key.waitForExistence(timeout: 10))
        key.tap(withNumberOfTaps: 4, numberOfTouches: 1)
        finishModelEditing()
    }

    @MainActor
    private func saveProvider() {
        let button = element("provider_save_button")
        XCTAssertTrue(button.label.contains("保存平台"))
        XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        button.tap()
        let saved = button.waitForNonExistence(timeout: 10)
        if !saved { capture("平台保存未完成") }
        XCTAssertTrue(saved)
    }

    func testCostGuardMigratesFromDisabledAccountAndStaysOffWhenExplicitlyDisabled() throws {
        let legacy = """
        {"items":[
            {"endpoint":"https://one.test/v1","name":"old","key":"fixture","enabled":false,"enableCostGuard":true},
            {"endpoint":"https://two.test/v1","name":"other","key":"second","providerId":"selected"}
        ],"selected":1}
        """
        var accounts = try XCTUnwrap(ModelProfiles.decode(Data(legacy.utf8)))
        XCTAssertEqual(accounts.enableCostGuard, true)
        XCTAssertNil(accounts.items.first?.enableCostGuard)
        XCTAssertEqual(accounts.selected, 1)
        XCTAssertEqual(accounts.current?.providerId, "selected")
        XCTAssertEqual(accounts.items.map(\.key), ["fixture", "second"])
        accounts.enableCostGuard = false
        let roundTrip = try XCTUnwrap(ModelProfiles.decode(JSONEncoder().encode(accounts)))
        XCTAssertEqual(roundTrip.enableCostGuard, false)
        XCTAssertEqual(roundTrip, accounts)
    }

    func testClearingSavedKeyRevokesTheGrantEvenAtTheSameEndpoint() throws {
        let profile = ModelProfile(endpoint: "https://model.test/v1", name: "chat", key: UUID().uuidString,
                                   providerId: "demo", revision: UUID().uuidString)
        let input = ModelInput(position: 0, endpoint: profile.endpoint, name: profile.name, replacementKey: "",
                               enableCostGuard: false, providerId: "demo", providerName: "demo", presetId: "custom",
                               wireProtocol: "openai", models: [profile.name], enabled: false,
                               requiresKey: true, supportsTimestamps: true, removal: profile.model)
        XCTAssertTrue(input.canClearKey(current: profile.model, transcription: false))
        let draft = try XCTUnwrap(ModelProfile.draft(input, original: profile, account: .chat))
        let restored = try XCTUnwrap(ModelProfiles.decode(JSONEncoder().encode(draft))?.items.first)
        XCTAssertTrue(restored.key.isEmpty)
        XCTAssertFalse(restored.available)
        XCTAssertNotEqual(restored.revision, profile.revision)
    }

    @MainActor
    func testModelProfiles() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("使用模拟器专用钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        app.launch()
        func fill(_ name: String) {
            fillProviderField("provider_field_base_url", "https://example.test/v1")
            fillTestCredential()
            fillProviderField("provider_custom_model_input", name)
            reachableAction("provider_custom_model_add").tap()
        }
        func relaunch() {
            app.terminate()
            app.launch()
            element("model-settings").tap()
        }
        func remove() {
            element("edit-model-0").tap()
            modelDeleteButton().tap()
            let confirm = element("confirm-model-delete")
            confirm.tap()
            XCTAssertTrue(confirm.waitForNonExistence(timeout: 10))
            relaunch()
        }
        element("model-settings").tap()
        fill("first")
        reachableAction("model-cost-guard").tap()
        saveProvider()
        relaunch()
        XCTAssertTrue(element("select-model-0").label.contains("使用中"))
        element("model-add").tap()
        fill("second")
        XCTAssertEqual(reachableAction("model-cost-guard").value as? String, "1")
        saveProvider()
        relaunch()
        XCTAssertTrue(element("select-model-1").label.contains("使用中"))
        let first = element("select-model-0")
        first.tap()
        XCTAssertTrue(first.waitForNonExistence(timeout: 10))
        relaunch()
        XCTAssertTrue(element("select-model-0").label.contains("使用中"))
        capture("模型切换")
        element("edit-model-0").tap()
        fillProviderField("provider_field_name", "updated")
        XCTAssertEqual(reachableAction("model-cost-guard").value as? String, "1")
        saveProvider()
        element("model-settings").tap()
        XCTAssertTrue(element("model-title-0").label.lowercased().contains("updated"))
        remove()
        remove()
        fill("third")
        let guardAfterRemoval = reachableAction("model-cost-guard")
        XCTAssertEqual(guardAfterRemoval.value as? String, "1")
        guardAfterRemoval.tap()
        saveProvider()
        relaunch()
        element("edit-model-0").tap()
        XCTAssertEqual(reachableAction("model-cost-guard").value as? String, "0")
        #endif
    }

    @MainActor
    func testSpeechModelSettingsStaySeparateFromChat() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("使用模拟器专用钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        func openSpeech() {
            app.launch()
            element("appearance-settings").tap()
            element("settings_entry_subtitle_recognition").tap()
            _ = element("settings_panel_subtitle_recognition")
        }

        openSpeech()
        reachableAction("provider_add_asr").tap()
        element("provider_preset_custom_asr").tap()
        fillProviderField("provider_field_base_url", "https://speech.example.test/v1")
        _ = reachableAction("provider_field_asr_model")
        fillTestCredential()
        saveProvider()
        _ = element("provider_row_asr_asr-custom")
        app.terminate()
        openSpeech()
        capture("字幕识别平台")
        element("provider_row_asr_asr-custom").tap()
        let model = reachableAction("provider_field_asr_model")
        XCTAssertTrue(model.label.contains("whisper-1") || model.value as? String == "whisper-1")
        _ = modelDeleteButton()
        app.terminate()
        app.launch()
        element("model-settings").tap()
        _ = reachableAction("provider_field_base_url")
        #endif
    }

    @MainActor
    func testBackupAndTransferKeepCameraOffUntilScanning() {
        app.launch()
        element("appearance-settings").tap()
        reachableAction("settings_entry_storage").tap()
        _ = element("settings_cache_bytes")
        XCTAssertFalse(element("settings_clear_cache_button").isEnabled)
        _ = reachableAction("settings_export_share_button")
        _ = reachableAction("settings_export_saf_button")
        _ = reachableAction("settings_import_button")
        capture("配置备份")
        element("settings_back_button").tap()
        reachableAction("settings_entry_transfer").tap()
        _ = element("transfer_receive_button")
        capture("从电脑导入密钥")
        element("transfer_receive_button").tap()
        _ = element("transfer_code")
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(lookup("transfer_code").waitForNonExistence(timeout: 10))
        _ = element("transfer_receive_button")
    }

    @MainActor
    func testAutomaticOverviewCanBeDisabledWithoutChangingCommunityConsent() {
        func openOverview() -> XCUIElement {
            app.launch()
            element("appearance-settings").tap()
            reachableAction("settings_entry_overview_chat").tap()
            return element("settings_auto_overview_toggle")
        }
        let automatic = openOverview()
        XCTAssertEqual(automatic.value as? String, "1")
        XCTAssertEqual(element("settings_overview_comments_toggle").value as? String, "0")
        XCTAssertEqual(element("settings_overview_danmaku_toggle").value as? String, "0")
        automatic.tap()
        XCTAssertEqual(automatic.value as? String, "0")
        capture("自动总结已关闭")
        app.terminate()
        let restored = openOverview()
        XCTAssertEqual(restored.value as? String, "0")
        restored.tap()
        XCTAssertEqual(restored.value as? String, "1")
    }

    @MainActor
    func testSearchNeedsConsentAndRestoresItsDisabledState() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("使用模拟器专用钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        func openSearch() -> XCUIElement {
            app.launch()
            element("appearance-settings").tap()
            reachableAction("settings_entry_overview_chat").tap()
            return reachableAction("settings_web_search_toggle")
        }
        let toggle = openSearch()
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.tap()
        let consent = element("confirm-web-search")
        capture("联网搜索确认")
        consent.tap()
        XCTAssertTrue(consent.waitForNonExistence(timeout: 10))
        XCTAssertEqual(toggle.value as? String, "1")
        XCTAssertEqual(reachableAction("settings_allow_paid_search_toggle").value as? String, "0")
        toggle.tap()
        XCTAssertEqual(toggle.value as? String, "0")
        app.terminate()
        XCTAssertEqual(openSearch().value as? String, "0")
        #endif
    }

    @MainActor
    func testOnboardingOnlyAppearsBeforeFirstStart() {
        app.launchArguments = []
        app.launch()
        let finish = element("onboarding_finish_button")
        capture("首次引导")
        finish.tap()
        _ = element("video-link")
        app.terminate()
        app.launch()
        _ = element("video-link")
        XCTAssertFalse(finish.exists)
    }

    @MainActor
    func testVideoActions() {
        app.launch()
        let field = element("video-link")
        field.tap()
        field.typeText("https://example.com/watch")
        capture("视频打开方式")
        element("forward").tap()
        XCTAssertTrue(element("video-error").label.contains("有效的 B 站"))
        element("chat").tap()
        XCTAssertTrue(element("video-error").label.contains("有效的 B 站"))
        app.terminate()
        app.launch()
        XCTAssertFalse(element("video-link").value as? String == "https://example.com/watch")
    }

    @MainActor
    func testReturnToReaderThroughMainTabs() {
        app.launchArguments.append(contentsOf: ["-PauseFirstReply", "-ShowOfflineSample"])
        app.launch()
        let sample = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "打开离线双语样本")
        ).firstMatch
        XCTAssertTrue(sample.waitForExistence(timeout: 30))
        XCTAssertTrue(sample.isHittable)
        capture("伴读首页")
        sample.tap()
        element("unified_chat_drawer_button").tap()
        let onlyThisVideo = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "当前视频")
        ).firstMatch
        XCTAssertTrue(onlyThisVideo.waitForExistence(timeout: 10))
        onlyThisVideo.tap()
        _ = element("drawer_new_conversation")
        capture("视频内会话筛选")
        element("unified_chat_drawer_close").tap()
        element("en").tap()
        element("subtitle_cue_body_1").tap()
        element("chat-tab").tap()
        element("context").tap()
        XCTAssertTrue(element("answer-0").label.contains("以下是"))
        element("reader-back").tap()
        element("main_tab_chat").tap()
        element("unified_chat_drawer_button").tap()
        _ = element("unified_chat_drawer_search")
        capture("对话记录")
        element("unified_chat_drawer_close").tap()
        element("main_tab_me").tap()
        _ = element("me_item_history")
        capture("个人中心")
        element("me_item_favorites").tap()
        _ = element("favorites_login_button")
        _ = element("favorites_official_web_button")
        capture("未登录收藏夹")
        element("favorites_official_web_button").tap()
        _ = element("library_back_button")
        element("library_close_button").tap()
        _ = element("favorites_login_button")
        element("favorites_back_button").tap()
        element("main_tab_companion").tap()
        element("resume-reader").tap()
        XCTAssertTrue(element("selected").label.contains("0:09"))
        XCTAssertTrue(element("answer-0").label.contains("以下是"))
        stopAndRetryEnglishReply()
    }

    @MainActor
    func testGeneralChatOpensModelSettingsWithoutAConfiguredAccount() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("使用模拟器专用钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        app.launch()
        element("main_tab_chat").tap()
        element("setup-chat").tap()
        _ = reachableAction("provider_field_base_url")
        _ = reachableAction("provider_custom_model_input")
        #endif
    }

    @MainActor
    private func dismissKeyboardTutorial() {
        // 新建模拟器第一次输入英文时，键盘的滑行输入提示会截获应用的点击。
        let hint = app.staticTexts.matching(NSPredicate(
            format: "label BEGINSWITH %@", "Speed up your typing by sliding your finger"
        )).firstMatch
        guard hint.exists else { return }
        let next = app.buttons.matching(NSPredicate(format: "label == %@", "Continue")).firstMatch
        XCTAssertTrue(next.wait(for: \.isHittable, toEqual: true, timeout: 8))
        next.tap()
        XCTAssertTrue(hint.waitForNonExistence(timeout: 8))
    }

    @MainActor
    func testOfflineGeneralChatKeepsItsAnswerAndDraftAcrossTabs() {
        app.launchArguments = ["-OfflineSample", "-GeneralChat"]
        app.launch()
        element("main_tab_chat").tap()
        let input = element("question")
        input.tap()
        input.typeText("first question")
        dismissKeyboardTutorial()
        XCTAssertEqual(input.value as? String, "first question")
        element("send").tap()
        let answer = element("answer-0")
        let finished = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "这是离线普通对话的回答。"), object: answer
        )
        XCTAssertEqual(XCTWaiter.wait(for: [finished], timeout: 15), .completed)
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "selected").firstMatch.exists)
        input.tap()
        input.typeText("next draft")
        element("unified_chat_drawer_button").tap()
        _ = element("unified_chat_drawer_search")
        element("unified_chat_drawer_close").tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        element("main_tab_me").tap()
        _ = element("me_item_history")
        element("main_tab_chat").tap()
        XCTAssertTrue(element("answer-0").label.contains("这是离线普通对话的回答。"))
        XCTAssertEqual(element("question").value as? String, "next draft")
        capture("普通对话跨页草稿")
    }

    @MainActor
    func testReadingAndFollowUp() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        XCTAssertTrue(element("count").label.contains("69 段"))
        element("subtitle_translation_toggle").tap()
        _ = element("translated")
        let first = element("subtitle_cue_body_0")
        XCTAssertTrue(first.label.contains("示例译文"))
        capture("逐句译文")
        element("original").tap()
        XCTAssertFalse(first.label.contains("示例译文"))
        let search = element("reader_subtitle_search")
        search.tap()
        search.typeText("AI")
        XCTAssertTrue(element("subtitle_search_match_count").label.contains("1/20"))
        element("subtitle_cue_body_0").tap()
        capture("中文搜索")
        element("chat-tab").tap()
        element("example").tap()
        _ = element("answer-0")
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("中文第1段"))
        element("context").tap()
        _ = element("answer-1")
        _ = element("send")
        XCTAssertTrue(element("answer-1").label.contains("附近的原文"))
        capture("对话与追问")
    }

    @MainActor
    func testSubtitleQuote() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("subtitle_cue_body_1").press(forDuration: 1.0)
        element("subtitle_cue_body_0").tap()
        XCTAssertTrue(element("subtitle_selection_count").label.contains("已选 2 条"))
        let speech = element("speak_quote")
        speech.tap()
        XCTAssertTrue(speech.label.contains("停止朗读"))
        capture("朗读所选字幕")
        speech.tap()
        XCTAssertEqual(speech.label, "朗读")
        _ = element("subtitle_action_share")
        capture("分享选段和引用提问")
        element("subtitle_action_ask_ai").tap()
        XCTAssertTrue(element("reader_chat_quote_clear").isEnabled)
        XCTAssertTrue(element("selected").label.contains("0:00"))
        XCTAssertTrue(element("send").isEnabled)
        capture("引用提问草稿")
    }

    @MainActor
    private func previewQuoteCard() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("subtitle_cue_body_1").press(forDuration: 1.0)
        element("subtitle_cue_body_0").tap()
        element("subtitle_action_quote_card").tap()
        _ = element("quote_card_preview_image")
        XCTAssertTrue(element("quote_card_save_as_button").isEnabled)
    }

    @MainActor
    func testShareQuoteCardForSelectedBilingualCues() {
        previewQuoteCard()
        capture("金句卡预览")
        element("quote_card_share_button").tap()
        // 图片和文本的首屏操作列表不同，核对系统实际收到的文件与类型。
        XCTAssertTrue(element("LP.CaptionBar.TopCaption").label.contains("quote-0-00"))
        XCTAssertTrue(element("LP.CaptionBar.BottomCaption").label.localizedCaseInsensitiveContains("PNG"))
        capture("系统分享金句卡")
    }

    @MainActor
    func testSaveQuoteCardOpensDocumentPicker() {
        previewQuoteCard()
        element("quote_card_save_as_button").tap()
        let save = app.buttons.matching(
            NSPredicate(format: "label IN %@", ["Save", "存储", "保存"])
        ).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 15))
        XCTAssertTrue(save.isHittable)
        capture("另存为金句卡")
    }

    @MainActor
    func testSubtitlePreferencesPersistAcrossRelaunch() {
        func openOptions() -> XCUIElement {
            app.launch()
            element("appearance-settings").tap()
            reachableAction("settings_entry_subtitle").tap()
            _ = element("settings_panel_subtitle")
            return reachableAction("settings_subtitle_include_timestamp")
        }
        let timestamps = openOptions()
        XCTAssertEqual(timestamps.value as? String, "1")
        timestamps.tap()
        XCTAssertEqual(timestamps.value as? String, "0")
        XCTAssertEqual(element("settings_subtitle_include_date").value as? String, "1")
        capture("字幕与翻译")
        app.terminate()
        let restored = openOptions()
        XCTAssertEqual(restored.value as? String, "0")
        restored.tap()
        XCTAssertEqual(restored.value as? String, "1")
    }

    @MainActor
    private func previewExport() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("reader_subtitle_search").tap()
        element("reader_subtitle_search").typeText("AI")
        XCTAssertTrue(element("subtitle_search_match_count").label.contains("1/20"))
        element("reader-actions").tap()
        element("export").tap()
        _ = element("export-srt")
        _ = element("export-vtt")
        element("export-txt").tap()
        let name = element("subtitle_export_filename")
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label ENDSWITH[c] %@", ".txt"), object: name)
        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 10), .completed)
        XCTAssertTrue(element("subtitle_export_share_button").wait(for: \.isEnabled, toEqual: true, timeout: 10))
        XCTAssertTrue(element("subtitle_export_save_as_button").isEnabled)
    }

    @MainActor
    func testSaveAsOpensSubtitleDocumentPicker() {
        previewExport()
        element("subtitle_export_save_as_button").tap()
        let save = app.buttons.matching(
            NSPredicate(format: "label IN %@", ["Save", "存储", "保存"])
        ).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 15))
        XCTAssertTrue(save.isHittable)
        capture("另存为整轨字幕")
    }

    @MainActor
    func testSubtitleExport() {
        previewExport()
        element("subtitle_export_share_button").tap()
        let save = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ OR label == %@", "Save to Files", "存储到“文件”")
        ).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        capture("导出完整字幕")
    }

    @MainActor
    func testSummaryAndFollowUp() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("reader_subtitle_search").tap()
        element("reader_subtitle_search").typeText("AI")
        element("chat-tab").tap()
        element("reader_overview_generate").tap()
        XCTAssertTrue(element("reader_overview_summary_text_0").label.contains("AI 幻觉"))
        capture("总结和章节")
        reachableAction("reader_overview_chapter_jump_1").tap()
        XCTAssertTrue(element("count").label.contains("69 段"))
        element("chat-tab").tap()
        XCTAssertFalse(element("selected").label.contains("0:00"))
        reachableAction("chat_quick_prompt_0").tap()
        _ = element("answer-0")
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("幻觉"))
    }

    @MainActor
    private func openSpeechRate() -> XCUIElement {
        app.launch()
        element("appearance-settings").tap()
        element("settings_entry_appearance").tap()
        _ = element("settings_font_scale_value")
        app.swipeUp()
        return reachableAction("tts_rate")
    }

    @MainActor
    private func chooseSpeechRate(_ value: String, on row: XCUIElement) {
        row.tap()
        let option = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", value)).firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10))
        option.tap()
        let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", value), object: row)
        wait(for: [changed], timeout: 10)
        XCTAssertTrue(row.label.contains(value))
    }

    @MainActor
    func testSpeechRateSurvivesRestartAndResets() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("只在模拟器中更改朗读偏好")
        #else
        let rate = openSpeechRate()
        XCTAssertTrue(rate.label.contains("×"))
        try XCTSkipUnless(rate.label.contains("1.0×"), "保留设备已设置的语速")
        chooseSpeechRate("1.25×", on: rate)
        app.terminate()
        let restored = openSpeechRate()
        XCTAssertTrue(restored.label.contains("1.25×"))
        _ = element("tts_volume")
        _ = element("tts_preview")
        capture("系统朗读语速")
        chooseSpeechRate("1.0×", on: restored)
        app.terminate()
        XCTAssertTrue(openSpeechRate().label.contains("1.0×"))
        #endif
    }

    @MainActor
    func testOfflineFormulaAndDiagram() {
        app.launchArguments = ["-OfflineSample", "-RichMediaReply"]
        app.launch()
        element("chat-tab").tap()
        element("example").tap()
        _ = element("answer-0")
        _ = element("send")
        let diagram = element("rich_media_image")
        XCTAssertTrue(diagram.label.contains("流程图"))
        XCTAssertTrue(diagram.isHittable)
        // 消息正文可合并子节点，渲染成功的公式会提供独立的朗读描述。
        let formula = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ OR label CONTAINS %@", "math_block", "公式 \\frac{1}{2}")
        ).firstMatch
        XCTAssertTrue(formula.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(formula.frame.height, 0)
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "rich_media_fallback").firstMatch.exists)
        capture("公式与流程图")
        diagram.tap()
        let close = element("fullscreen_rich_media_close")
        capture("全屏查看流程图")
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 10))
    }

    private func matchesAppearance(_ image: CGImage, dark: Bool, editorial: Bool) -> Bool {
        // 去掉上下系统区域。用主体亮度判断明暗，跳过中性色，再看强调色偏蓝还是偏橙。
        var pixels = [UInt8](repeating: 0, count: 128 * 192 * 4)
        let drawn = pixels.withUnsafeMutableBytes { data -> Bool in
            guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(
                data: data.baseAddress, width: 128, height: 192, bitsPerComponent: 8, bytesPerRow: 128 * 4,
                space: space, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            context.interpolationQuality = .none
            context.draw(image, in: CGRect(x: 0, y: -24, width: 128, height: 240))
            return true
        }
        guard drawn else { return false }
        var green = 0
        var accent = 0
        for offset in stride(from: 0, to: pixels.count, by: 4) {
            green += Int(pixels[offset + 1])
            let delta = Int(pixels[offset]) - Int(pixels[offset + 2])
            if abs(delta) > 48 { accent += delta }
        }
        return (green < 128 * 192 * 128) == dark && (editorial ? accent > 0 : accent < 0)
    }

    @MainActor
    private func captureAppearance(_ name: String, dark: Bool, editorial: Bool) {
        // UIKit 的选中态可能先于 Compose 画面更新。附件保留实际参与判定的那一帧。
        var frame: XCUIScreenshot?
        func rendered() -> Bool {
            frame = app.screenshot()
            guard let image = frame?.image.cgImage else { return false }
            return matchesAppearance(image, dark: dark, editorial: editorial)
        }
        let check = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in rendered() }, object: app)
        let result = XCTWaiter.wait(for: [check], timeout: 8)
        capture(name, snapshot: frame)
        XCTAssertEqual(result, .completed, "截图「\(name)」的明暗或强调色不符。")
    }

    @MainActor
    private func launchAppearance() {
        app.launch()
        element("appearance-settings").tap()
        element("settings_entry_appearance").tap()
        _ = element("settings_font_scale_value")
    }

    @MainActor
    private func labeledElement(_ label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    @MainActor
    private func selectedAppearance(_ labels: [String]) throws -> String {
        let choices = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", labels as NSArray))
        return try XCTUnwrap(choices.allElementsBoundByIndex.first { $0.isSelected }?.label)
    }

    @MainActor
    private func chooseAppearance(_ label: String) {
        let option = labeledElement(label)
        XCTAssertTrue(option.wait(for: \.isHittable, toEqual: true, timeout: 8), label)
        option.tap()
        XCTAssertTrue(option.wait(for: \.isSelected, toEqual: true, timeout: 8), label)
    }

    @MainActor
    private func closeAppearance() {
        let entry = lookup("settings_entry_appearance")
        let hasSidebar = entry.exists
        let back = element("settings_back_button")
        back.tap()
        if !hasSidebar {
            XCTAssertTrue(entry.waitForExistence(timeout: 8))
            back.tap()
        }
        XCTAssertTrue(back.waitForNonExistence(timeout: 8))
    }

    @MainActor
    private func restoreAppearance(mode: String, palette: String) {
        if !lookup("settings_font_scale_value").exists { launchAppearance() }
        let reset = lookup("settings_font_scale_reset")
        if reset.exists { reset.tap() }
        XCTAssertTrue(element("settings_font_scale_value").wait(for: \.label, toEqual: "100%", timeout: 8))
        chooseAppearance(palette)
        chooseAppearance(mode)
    }

    @MainActor
    func testAppearancePersistsAcrossPagesAndRelaunch() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("只在模拟器中更改外观偏好")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        app.launchArguments = ["-OfflineSample", "-GeneralChat"]
        launchAppearance()
        let scale = element("settings_font_scale_value")
        try XCTSkipUnless(scale.label == "100%", "保留模拟器已设置的阅读字号")
        let mode = try selectedAppearance(["跟随系统", "系统", "浅色", "深色"])
        let palette = try selectedAppearance(["蓝雾玻璃", "数字刊物"])
        addTeardownBlock { @MainActor in self.restoreAppearance(mode: mode, palette: palette) }

        chooseAppearance("蓝雾玻璃")
        chooseAppearance("深色")
        captureAppearance("外观-蓝雾玻璃-深色", dark: true, editorial: false)
        chooseAppearance("浅色")
        captureAppearance("外观-蓝雾玻璃-浅色", dark: false, editorial: false)
        chooseAppearance("数字刊物")
        captureAppearance("外观-数字刊物-浅色", dark: false, editorial: true)
        chooseAppearance("深色")
        captureAppearance("外观-数字刊物-深色", dark: true, editorial: true)

        let slider = reachableAction("settings_font_scale_slider")
        let preview = element("settings_font_scale_preview")
        let originalHeight = preview.frame.height
        let thumb = slider.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let upper = slider.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5))
        thumb.press(forDuration: 0.15, thenDragTo: upper)
        XCTAssertTrue(scale.wait(for: \.label, toEqual: "130%", timeout: 8),
                      "滑动后为 \(scale.label)，滑杆区域 \(slider.frame)")
        XCTAssertGreaterThan(preview.frame.height, originalHeight)
        closeAppearance()
        let sample = labeledElement("打开离线双语样本")
        XCTAssertTrue(sample.wait(for: \.isHittable, toEqual: true, timeout: 10))
        sample.tap()
        _ = element("subtitle_cue_body_1")
        captureAppearance("离线字幕-数字刊物-深色-130%", dark: true, editorial: true)
        element("reader-actions").tap()
        element("font-menu").tap()
        XCTAssertEqual(element("font-value").label, "130%")

        app.terminate()
        launchAppearance()
        XCTAssertTrue(labeledElement("深色").isSelected)
        XCTAssertTrue(labeledElement("数字刊物").isSelected)
        XCTAssertEqual(element("settings_font_scale_value").label, "130%")
        captureAppearance("重启外观-数字刊物-深色-130%", dark: true, editorial: true)
        #endif
    }

    @MainActor
    func testReadingScale() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("reader-actions").tap()
        element("font-menu").tap()
        element("font-larger").tap()
        XCTAssertEqual(element("font-value").label, "110%")
        app.terminate()
        app.launch()
        element("chat-tab").tap()
        element("reader_overview_generate").tap()
        _ = element("reader_overview_summary_text_0")
        element("font-menu").tap()
        XCTAssertEqual(element("font-value").label, "110%")
        capture("对话内调整阅读字号")
        element("font-reset").tap()
        XCTAssertEqual(element("font-value").label, "100%")
    }

    @MainActor
    func testPreviewReadingFontAndLicenseWithoutDownloading() {
        app.launch()
        element("appearance-settings").tap()
        element("settings_entry_appearance").tap()
        let font = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "MiSans")).firstMatch
        XCTAssertTrue(font.waitForExistence(timeout: 10))
        XCTAssertTrue(font.isHittable)
        font.tap()
        let small = element("reading_font_preview_15")
        XCTAssertGreaterThan(small.frame.height, 0)
        capture("阅读字体小号预览")
        let large = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "20 px")).firstMatch
        XCTAssertTrue(large.waitForExistence(timeout: 10))
        large.tap()
        XCTAssertGreaterThan(element("reading_font_preview_20").frame.height, 0)
        XCTAssertTrue(small.waitForNonExistence(timeout: 10))
        capture("阅读字体大号预览")
        let title = "MiSans 许可协议"
        let license = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(license.isHittable)
        license.tap()
        let document = app.navigationBars[title]
        XCTAssertTrue(document.waitForExistence(timeout: 10))
        capture("阅读字体许可")
        let done = document.buttons.matching(NSPredicate(
            format: "label ==[c] %@ OR label ==[c] %@ OR label == %@ OR label == %@",
            "Done", "Close", "完成", "关闭"
        )).firstMatch
        XCTAssertTrue(done.wait(for: \.isHittable, toEqual: true, timeout: 10))
        done.tap()
        XCTAssertTrue(document.waitForNonExistence(timeout: 10))
        let cancel = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "取消")).firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertTrue(large.waitForNonExistence(timeout: 10))
    }

    @MainActor
    private func assertPortraitReader() {
        let window = app.windows.firstMatch
        XCTAssertTrue(window.wait(for: \.frame.hasLandscapeSize, toEqual: false, timeout: 10))
        XCTAssertGreaterThan(window.frame.height, window.frame.width)
        XCTAssertTrue(lookup("chat-tab").wait(for: \.exists, toEqual: window.frame.width < 600, timeout: 10))
    }

    @MainActor
    private func assertWideReader() {
        let window = app.windows.firstMatch
        XCTAssertTrue(window.wait(for: \.frame.hasLandscapeSize, toEqual: true, timeout: 10))
        let time = element("selected")
        XCTAssertTrue(time.label.contains("0:09"))
        let search = element("reader_subtitle_search")
        XCTAssertTrue(search.isHittable && time.frame.width > 0)
        XCTAssertLessThan(search.frame.maxX, time.frame.minX)
    }

    @MainActor
    func testWideReaderRetainsContextAcrossRotationAndBackground() {
        let device = XCUIDevice.shared
        device.orientation = .portrait
        defer { device.orientation = .portrait }
        app.launchArguments = ["-OfflineSample", "-PauseFirstReply"]
        app.launch()
        _ = element("count")
        assertPortraitReader()
        element("en").tap()
        XCTAssertTrue(element("count").label.contains("51 段"))
        element("subtitle_cue_body_1").tap()
        device.orientation = .landscapeLeft
        assertWideReader()
        capture("横屏字幕与对话双栏", wide: true)
        element("context").tap()
        XCTAssertTrue(element("answer-0").label.contains("以下是"))
        device.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        device.orientation = .portrait
        assertPortraitReader()
        XCTAssertTrue(element("count").label.contains("51 段"))
        capture("返回前台的竖屏阅读位置")
        device.orientation = .landscapeRight
        assertWideReader()
        stopAndRetryEnglishReply()
        capture("返回前台并重试英文对话", wide: true)
    }

    @MainActor
    func testSwitchTrackStopAndRetry() {
        app.launchArguments = ["-OfflineSample", "-PauseFirstReply"]
        app.launch()
        element("en").tap()
        XCTAssertTrue(element("count").label.contains("51 段"))
        element("subtitle_cue_body_1").tap()
        element("chat-tab").tap()
        XCTAssertTrue(element("selected").label.contains("0:09"))
        element("context").tap()
        XCTAssertTrue(element("answer-0").label.contains("以下是"))
        stopAndRetryEnglishReply()
        capture("英文字幕重试")
    }
}
