import AppIntents
import BiliScriptKit
import Foundation

// 只加入主应用。快捷指令可能早于首个阅读器控制器启动。
@MainActor private let deviceShortcutHost = ShortcutHost()

extension AppleBridge: ShortcutEntry {
    func shortcutHost() -> ShortcutHost {
        MainActor.assumeIsolated { deviceShortcutHost }
    }
}

struct QuickReadingIntent: AppIntent {
    static let title: LocalizedStringResource = "快捷伴读"
    static let description: IntentDescription? = IntentDescription("打开伴读首页，可预填视频链接或编号。")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground(.immediate) }
    @available(iOS, deprecated: 26.0)
    static var openAppWhenRun: Bool { true }
    #else
    static var openAppWhenRun: Bool { true }
    #endif

    @Parameter(title: "视频链接或编号")
    var videoLink: String?

    static var parameterSummary: some ParameterSummary {
        Summary("打开伴读首页") {
            \.$videoLink
        }
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        let link = videoLink.flatMap { VideoLink.extract(in: $0) }
        deviceShortcutHost.receive(target: ShortcutTarget(history: false, link: link))
        return .result()
    }
}

struct WatchHistoryIntent: AppIntent {
    static let title: LocalizedStringResource = "观看历史"
    static let description: IntentDescription? = IntentDescription("打开哔哩哔哩观看历史。")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground(.immediate) }
    @available(iOS, deprecated: 26.0)
    static var openAppWhenRun: Bool { true }
    #else
    static var openAppWhenRun: Bool { true }
    #endif

    @MainActor
    func perform() async throws -> some IntentResult {
        deviceShortcutHost.receive(target: ShortcutTarget(history: true, link: nil))
        return .result()
    }
}

struct DeviceShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickReadingIntent(),
            phrases: ["打开 \(.applicationName) 伴读"],
            shortTitle: "快捷伴读",
            systemImageName: "book"
        )
        AppShortcut(
            intent: WatchHistoryIntent(),
            phrases: ["查看 \(.applicationName) 观看历史"],
            shortTitle: "观看历史",
            systemImageName: "clock.arrow.circlepath"
        )
    }
}
