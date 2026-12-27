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

    @MainActor
    func testReadingAndFollowUp() {
        app.launch()
        XCTAssertTrue(element("count").label.contains("69 段"))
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
    func testSwitchTrackStopAndRetry() {
        app.launchArguments = ["-PauseFirstReply"]
        app.launch()
        element("en").tap()
        XCTAssertTrue(element("count").label.contains("51 段"))
        element("subtitle_cue_body_1").tap()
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
