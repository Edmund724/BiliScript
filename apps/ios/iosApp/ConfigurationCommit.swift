import Foundation

// 所有字段先比对预览快照，每次写入前后再读回。失败时只还原仍等于本次写入值的项。
struct ConfigurationWrite {
    enum Outcome: Equatable { case success, stale, failed, incompleteRollback }

    private let changed: Bool
    private let unchanged: () -> Bool
    private let applied: () -> Bool
    private let save: () -> Bool
    private let restore: () -> Bool

    init<Value: Equatable>(
        prior: Value, next: Value, read: @escaping () -> Value, write: @escaping (Value) -> Bool
    ) {
        changed = prior != next
        unchanged = { read() == prior }
        applied = { read() == next }
        save = { write(next) }
        restore = { write(prior) }
    }

    static func preference(
        _ key: String, prior: NSObject?, next: NSObject?, defaults: UserDefaults = .standard
    ) -> ConfigurationWrite {
        ConfigurationWrite(prior: prior, next: next, read: { defaults.object(forKey: key) as? NSObject }) {
            defaults.set($0, forKey: key)
            return true
        }
    }

    static func commit(_ plan: [ConfigurationWrite]) -> Outcome {
        guard plan.allSatisfy({ $0.unchanged() }) else { return .stale }
        var written: [ConfigurationWrite] = []
        func rollback(_ failure: Outcome) -> Outcome {
            var restored = true
            for item in written.reversed() {
                if item.unchanged() { continue }
                if !item.applied() || !item.restore() || !item.unchanged() { restored = false }
            }
            return restored ? failure : .incompleteRollback
        }
        for item in plan where item.changed {
            guard item.unchanged() else { return rollback(.stale) }
            guard item.save() else { return rollback(.failed) }
            written.append(item)
            guard item.applied() else { return rollback(.failed) }
        }
        return plan.allSatisfy({ $0.applied() }) ? .success : rollback(.stale)
    }
}
