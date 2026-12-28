import BiliScriptKit
import UIKit
import UserNotifications

// 该文件只属于主应用。扩展没有 UIApplication 后台宽限或任务通知入口。
extension AppleBridge: TaskEntry {
    func taskHost() -> TaskHost { DeviceTaskActivity.shared.host }
}

private final class DeviceTaskTime: NSObject, TaskTime {
    private var identifier = UIBackgroundTaskIdentifier.invalid
    private var fallback: NSObjectProtocol?

    init(expire: @escaping () -> Void) {
        super.init()
        MainActor.assumeIsolated {
            identifier = UIApplication.shared.beginBackgroundTask(withName: "BiliScript.Reader") { expire() }
            if identifier == .invalid {
                // 未获宽限时仍可在前台工作，进入后台即停止。
                fallback = NotificationCenter.default.addObserver(
                    forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
                ) { _ in expire() }
            }
        }
    }

    func endTime() {
        MainActor.assumeIsolated {
            if let fallback {
                NotificationCenter.default.removeObserver(fallback)
                self.fallback = nil
            }
            guard identifier != .invalid else { return }
            let current = identifier
            identifier = .invalid
            UIApplication.shared.endBackgroundTask(current)
        }
    }
}

final class DeviceTaskActivity: NSObject, TaskSystem, UNUserNotificationCenterDelegate {
    static let shared = DeviceTaskActivity()
    private let center = UNUserNotificationCenter.current()
    private let key = "readerTaskAlerts"
    fileprivate lazy var host = TaskHost(system: self)

    func install() {
        center.delegate = self
        NotificationCenter.default.addObserver(
            self, selector: #selector(refreshPermission(_:)), name: UIApplication.didBecomeActiveNotification, object: nil
        )
    }

    @objc private func refreshPermission(_ notification: Notification) {
        host.readAlerts { _ in }
    }

    var inBackground: Bool {
        MainActor.assumeIsolated { UIApplication.shared.applicationState == .background }
    }

    var nowSeconds: Double { Date().timeIntervalSince1970 }

    var alertRecords: String? {
        get { UserDefaults.standard.string(forKey: key) }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    func requestTime(expire: @escaping () -> Void) -> TaskTime {
        DeviceTaskTime(expire: expire)
    }

    func authorizeAlerts(prompt: Bool, result: @escaping (KotlinBoolean) -> Void) {
        Task { @MainActor in
            if prompt {
                guard UIApplication.shared.applicationState == .active,
                      (try? await center.requestAuthorization(options: [.alert])) == true else {
                    result(KotlinBoolean(bool: false))
                    return
                }
            }
            let settings = await center.notificationSettings()
            result(KotlinBoolean(bool: settings.authorizationStatus == .authorized && settings.alertSetting == .enabled))
        }
    }

    func postAlert(token: String, completed: Bool, result: @escaping (KotlinBoolean) -> Void) {
        let content = UNMutableNotificationContent()
        content.title = completed ? "任务已完成" : "任务未完成"
        content.body = completed ? "点按返回查看结果。" : "点按返回查看并重试。"
        center.add(UNNotificationRequest(identifier: token, content: content, trigger: nil)) { error in
            DispatchQueue.main.async { result(KotlinBoolean(bool: error == nil)) }
        }
    }

    func removeAlerts(tokens: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: tokens)
        center.removeDeliveredNotifications(withIdentifiers: tokens)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              response.notification.request.trigger == nil else { return }
        let token = response.notification.request.identifier
        await MainActor.run { host.handleTap(token: token) }
    }
}
