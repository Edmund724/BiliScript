import Foundation

@main
struct ConfigurationCommitSmoke {
    static func main() {
        let suite = "BiliScript.Configuration." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        defaults.set(false, forKey: "autoGenerateOverview")
        let toggle = ConfigurationWrite.preference("autoGenerateOverview", prior: NSNumber(value: false),
            next: NSNumber(value: true), defaults: defaults)
        let queue = ConfigurationWrite.preference("chatFollowUpMode", prior: nil, next: "steer" as NSString,
            defaults: defaults)
        var model = "first"
        let chat = ConfigurationWrite(prior: "first", next: "second", read: { model }) { model = $0; return true }
        let failed = ConfigurationWrite(prior: 0, next: 1, read: { 0 }) { _ in false }

        precondition(ConfigurationWrite.commit([chat, queue, toggle, failed]) == .failed)
        precondition(model == "first" && defaults.object(forKey: "chatFollowUpMode") == nil)
        precondition(defaults.object(forKey: "autoGenerateOverview") as? Bool == false)

        // 系统写入成功、第一次读回失败，回滚前仍需确认是本次写入值。
        var unreadable = false
        let readBack = ConfigurationWrite(prior: "first", next: "second", read: {
            if unreadable { unreadable = false; return "unavailable" }
            return model
        }) { value in
            model = value
            unreadable = value == "second"
            return true
        }
        precondition(ConfigurationWrite.commit([queue, readBack]) == .failed)
        precondition(model == "first" && defaults.object(forKey: "chatFollowUpMode") == nil)

        model = "other"
        precondition(ConfigurationWrite.commit([queue, chat]) == .stale)
        precondition(model == "other" && defaults.object(forKey: "chatFollowUpMode") == nil)
        model = "first"
        let conflict = ConfigurationWrite(prior: 0, next: 1, read: { 0 }) { _ in
            model = "updated elsewhere"
            return false
        }
        precondition(ConfigurationWrite.commit([queue, chat, conflict]) == .incompleteRollback)
        precondition(model == "updated elsewhere" && defaults.object(forKey: "chatFollowUpMode") == nil)

        model = "first"
        precondition(ConfigurationWrite.commit([chat, queue]) == .success)
        precondition(model == "second" && defaults.string(forKey: "chatFollowUpMode") == "steer")
        print("配置写入、失败还原、过期快照与并发修改保护通过")
    }
}
