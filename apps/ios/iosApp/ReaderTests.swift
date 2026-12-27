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
    func testModelProfiles() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("使用独立的模拟器钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        app.launch()
        func focus(_ field: XCUIElement) {
            // 新模拟器首次切换键盘布局时会弹出系统键盘介绍。
            if !field.isHittable {
                let intro = app.buttons["Continue"]
                if intro.waitForExistence(timeout: 2) {
                    intro.tap()
                } else if app.buttons["继续"].exists {
                    app.buttons["继续"].tap()
                }
            }
            field.tap()
        }
        func add(_ name: String) {
            let endpoint = element("model-endpoint")
            focus(endpoint)
            endpoint.typeText("https://example.test/v1")
            focus(element("model-name"))
            element("model-name").typeText(name)
            focus(element("model-key"))
            element("model-key").typeText("fixture")
            app.buttons["保存并使用"].tap()
        }
        app.buttons["模型"].tap()
        add("first")
        XCTAssertTrue(app.buttons["模型"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        app.buttons["模型"].tap()
        XCTAssertEqual(element("select-model-0").value as? String, "使用中")
        app.buttons["添加模型"].tap()
        add("second")
        XCTAssertTrue(app.buttons["模型"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        app.buttons["模型"].tap()
        XCTAssertEqual(element("select-model-1").value as? String, "使用中")
        element("select-model-0").tap()
        XCTAssertTrue(app.buttons["模型"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        app.buttons["模型"].tap()
        XCTAssertEqual(element("select-model-0").value as? String, "使用中")
        capture("模型切换")
        element("edit-model-0").tap()
        focus(element("model-name"))
        element("model-name").typeText("updated")
        app.buttons["保存并使用"].tap()
        app.buttons["模型"].tap()
        XCTAssertTrue(element("select-model-0").label.contains("updated"))
        for _ in 0..<2 {
            element("edit-model-0").tap()
            app.buttons["删除模型"].tap()
            app.buttons["确认删除"].tap()
            XCTAssertTrue(app.navigationBars["模型设置"].waitForNonExistence(timeout: 5))
            app.terminate()
            app.launch()
            app.buttons["模型"].tap()
        }
        _ = element("model-endpoint")
        #endif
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
    func testSubtitleQuote() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("cue-1").press(forDuration: 1.0)
        element("cue-0").tap()
        XCTAssertTrue(element("quote-count").label.contains("已选 2 段"))
        let speech = element("speak-quote")
        speech.tap()
        XCTAssertTrue(speech.label.contains("停止朗读"))
        capture("朗读所选字幕")
        speech.tap()
        XCTAssertEqual(speech.label, "朗读")
        _ = element("share-quote")
        capture("分享选段和引用提问")
        element("ask-quote").tap()
        XCTAssertTrue(element("selected").label.contains("0:00"))
        XCTAssertTrue(element("send").isEnabled)
        capture("引用提问草稿")
    }

    @MainActor
    func testSubtitleExport() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("search").tap()
        element("search").typeText("AI")
        XCTAssertTrue(element("matches").label.contains("20 段匹配"))
        element("export").tap()
        _ = element("export-srt")
        _ = element("export-vtt")
        element("export-txt").tap()
        let save = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ OR label == %@", "Save to Files", "存储到“文件”")
        ).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 10), app.debugDescription)
        capture("导出完整字幕")
    }

    @MainActor
    func testSummaryAndFollowUp() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("search").tap()
        element("search").typeText("AI")
        XCTAssertFalse(app.descendants(matching: .any)["summary-tab"].exists)
        element("chat-tab").tap()
        _ = element("question")
        element("summarize").tap()
        XCTAssertTrue(element("summary-text").label.contains("AI 幻觉"))
        capture("对话内的总结和章节")
        element("chapter-1").tap()
        XCTAssertTrue(element("count").label.contains("69 段"))
        element("chat-tab").tap()
        XCTAssertFalse(element("selected").label.contains("0:00"))
        if !element("suggestion-0").isHittable { element("summary-text").swipeUp() }
        element("suggestion-0").tap()
        _ = element("answer-0")
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("幻觉"))
    }

    @MainActor
    func testReadingScale() {
        app.launchArguments = ["-OfflineSample"]
        app.launch()
        element("font-menu").tap()
        element("font-larger").tap()
        XCTAssertEqual(element("font-value").label, "110%")
        app.terminate()
        app.launch()
        element("chat-tab").tap()
        element("summarize").tap()
        _ = element("summary-text")
        element("font-menu").tap()
        XCTAssertEqual(element("font-value").label, "110%")
        capture("对话内调整阅读字号")
        element("font-reset").tap()
        XCTAssertEqual(element("font-value").label, "100%")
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
