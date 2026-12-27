import XCTest

final class ReaderTests: XCTestCase {
    @MainActor private lazy var app = XCUIApplication()

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    @MainActor
    private func element(_ identifier: String) -> XCUIElement {
        let view = app.descendants(matching: .any).matching(identifier: identifier).firstMatch
        XCTAssertTrue(view.waitForExistence(timeout: 30), "找不到 \(identifier)")
        return view
    }

    @MainActor
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testSharedVideoLinks() {
        let direct = "https://www.bilibili.com/video/BV1qW4y1a7fU?p=2"
        let watchLater = "https://www.bilibili.com/list/watchlater?bvid=BV1qW4y1a7fU&p=2&share_source=copy"
        XCTAssertEqual(VideoLink.extract(in: direct), direct)
        XCTAssertEqual(VideoLink.extract(in: "【视频】 " + watchLater), direct)
        XCTAssertEqual(VideoLink.extract(in: "视频 https://b23.tv/xyz。"), "https://b23.tv/xyz")
        XCTAssertNil(VideoLink.extract(in: "https://www.bilibili.com@example.org/video/BV1qW4y1a7fU"))
    }

    @MainActor
    func testVideoActions() {
        app.launch()
        let field = element("video-link")
        field.tap()
        field.typeText("https://example.com/watch")
        capture("视频打开方式")
        for action in ["forward", "chat"] {
            element(action).tap()
            XCTAssertTrue(element("video-error").label.contains("有效的 B 站"))
        }
        app.terminate()
        app.launch()
        XCTAssertFalse(element("video-link").value as? String == "https://example.com/watch")
    }

    @MainActor
    func testReadingAndFollowUp() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        XCTAssertTrue(element("count").label.contains("69 段"))
        let search = element("search")
        search.tap()
        search.typeText("AI")
        XCTAssertTrue(element("matches").label.contains("20 段匹配"))
        element("cue-0").tap()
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
    func testSummaryAndFollowUp() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("search").tap()
        element("search").typeText("AI")
        element("summary-tab").tap()
        element("summarize").tap()
        XCTAssertTrue(element("summary-text").label.contains("AI 幻觉"))
        capture("总结和章节")
        element("chapter-1").tap()
        XCTAssertTrue(element("count").label.contains("69 段"))
        element("chat-tab").tap()
        XCTAssertFalse(element("selected").label.contains("0:00"))
        element("summary-tab").tap()
        element("suggestion-0").tap()
        _ = element("answer-0")
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("幻觉"))
    }

    @MainActor
    func testSwitchTrackStopAndRetry() {
        app.launchArguments = ["-OfflineSample", "-PauseFirstReply"]
        app.launch()
        element("en").tap()
        XCTAssertTrue(element("count").label.contains("51 段"))
        element("cue-1").tap()
        element("chat-tab").tap()
        XCTAssertTrue(element("selected").label.contains("0:09"))
        element("context").tap()
        XCTAssertTrue(element("answer-0").label.contains("以下是"))
        element("stop").tap()
        element("retry-0").tap()
        _ = element("answer-1")
        _ = element("send")
        XCTAssertTrue(element("answer-1").label.contains("EN-5"))
        capture("英文字幕重试")
    }
}
