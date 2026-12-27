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
    func testInbox() {
        let link = "https://www.bilibili.com/video/BV1mAam6tEL8?p=2"
        app.launch()
        let field = element("video-link")
        field.tap()
        field.typeText("Video https://www.bilibili.com/list/watchlater?bvid=BV1mAam6tEL8&p=2&share_source=copy")
        element("打开").tap()
        app.navigationBars.buttons.firstMatch.tap()
        _ = element(link)
        app.terminate()
        app.launch()
        capture("收件箱")
        element(link).tap()
        app.navigationBars.buttons.firstMatch.tap()
        let row = element(link)
        row.swipeLeft()
        let delete = app.buttons.matching(NSPredicate(format: "label IN %@", ["Delete", "删除"])).firstMatch
        if delete.waitForExistence(timeout: 2) { delete.tap() }
        XCTAssertTrue(row.waitForNonExistence(timeout: 5))
    }

    @MainActor
    func testReadingAndFollowUp() {
        app.launch()
        element("离线样本").tap()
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
    func testSwitchTrackStopAndRetry() {
        app.launchArguments = ["-PauseFirstReply"]
        app.launch()
        element("离线样本").tap()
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
