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
        throw XCTSkip("使用模拟器专用钥匙串记录")
        #else
        app.launchEnvironment["BILISCRIPT_TEST_PROFILE"] = UUID().uuidString
        app.launch()
        func fill(_ name: String) {
            let endpoint = element("model-endpoint")
            endpoint.tap()
            endpoint.typeText("https://example.test/v1")
            let model = element("model-name")
            model.tap()
            model.typeText(name)
            let key = element("model-key")
            key.tap()
            key.typeText("fixture")
        }
        func relaunch() {
            app.terminate()
            app.launch()
            element("model-settings").tap()
        }
        func save() {
            let button = element("model-save")
            button.tap()
            XCTAssertTrue(button.waitForNonExistence(timeout: 10))
        }
        func remove() {
            element("edit-model-0").tap()
            element("model-delete").tap()
            let confirm = element("confirm-model-delete")
            confirm.tap()
            XCTAssertTrue(confirm.waitForNonExistence(timeout: 10))
            relaunch()
        }
        element("model-settings").tap()
        fill("first")
        element("model-cost-guard").tap()
        save()
        relaunch()
        XCTAssertTrue(element("select-model-0").label.contains("使用中"))
        element("model-add").tap()
        fill("second")
        save()
        relaunch()
        XCTAssertTrue(element("select-model-1").label.contains("使用中"))
        let first = element("select-model-0")
        first.tap()
        XCTAssertTrue(first.waitForNonExistence(timeout: 10))
        relaunch()
        XCTAssertTrue(element("select-model-0").label.contains("使用中"))
        capture("模型切换")
        element("edit-model-0").tap()
        XCTAssertEqual(element("model-cost-guard").value as? String, "1")
        let name = element("model-name")
        name.tap()
        name.typeText("updated")
        save()
        element("model-settings").tap()
        XCTAssertTrue(element("model-title-0").label.lowercased().contains("updated"))
        remove()
        remove()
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
        element("forward").tap()
        XCTAssertTrue(element("video-error").label.contains("有效的 B 站"))
        element("chat").tap()
        XCTAssertTrue(element("video-error").label.contains("有效的 B 站"))
        app.terminate()
        app.launch()
        XCTAssertFalse(element("video-link").value as? String == "https://example.com/watch")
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
        let speech = element("speak-quote")
        speech.tap()
        XCTAssertTrue(speech.label.contains("停止朗读"))
        capture("朗读所选字幕")
        speech.tap()
        XCTAssertEqual(speech.label, "朗读")
        _ = element("subtitle_action_share")
        capture("分享选段和引用提问")
        element("subtitle_action_ask_ai").tap()
        XCTAssertTrue(element("selected").label.contains("0:00"))
        XCTAssertTrue(element("send").isEnabled)
        capture("引用提问草稿")
    }

    @MainActor
    func testSubtitleExport() {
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
        element("summarize").tap()
        XCTAssertTrue(element("summary-text").label.contains("AI 幻觉"))
        capture("总结和章节")
        element("chapter-1").tap()
        XCTAssertTrue(element("count").label.contains("69 段"))
        element("chat-tab").tap()
        XCTAssertFalse(element("selected").label.contains("0:00"))
        element("suggestion-0").tap()
        _ = element("answer-0")
        _ = element("send")
        XCTAssertTrue(element("answer-0").label.contains("幻觉"))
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
