import BiliScriptKit
import Foundation

extension AppleBridge: ConfigurationEntry {
    func configurationVault() -> ConfigurationVault { DeviceConfigurationVault() }
    func credentialReceiver() -> CredentialReceiver? { DeviceCredentialReceiver.generate() }
}

private extension ModelProfiles {
    var snapshot: SavedModels {
        SavedModels(items: items.map(\.model), selected: Int32(selected ?? -1), references: [], search: nil,
                    chatThinkingLevel: chatThinkingLevel, automaticRecognition: automaticRecognition == true,
                    enableCostGuard: enableCostGuard == true)
    }

    func merging(_ changes: [ModelInput], selecting identifier: String?, account: Account) -> ModelProfiles? {
        var updated = self
        var seen = Set<String>()
        for input in changes {
            let index = Int(input.position)
            guard seen.insert(input.providerId).inserted, index == -1 || items.indices.contains(index),
                  !items.indices.contains(where: { $0 != index && items[$0].providerId == input.providerId }),
                  let row = ModelProfile.draft(input, original: index >= 0 ? items[index] : nil, account: account),
                  row.endpoint == input.endpoint else { return nil }
            if index == -1 {
                updated.items.append(row)
            } else {
                updated.items[index] = row
                if updated.selected == index && !row.available { updated.selected = nil }
            }
        }
        if let identifier {
            guard seen.contains(identifier),
                  let index = updated.items.firstIndex(where: { $0.providerId == identifier && $0.available })
            else { return nil }
            updated.selected = index
            if account == .transcription { updated.automaticRecognition = nil }
        }
        if account == .search && !changes.isEmpty && (webSearchEnabled == nil || updated.selected != selected) {
            updated.webSearchEnabled = false
            updated.allowPaidSearchProviders = false
        }
        return updated
    }
}

private struct LocalPreferences {
    private let values: [String: NSObject]
    let encoded: String

    init?() {
        var data: [String: NSObject] = [:]
        let stored = UserDefaults.standard
        for key in BackupPreferences.shared.keys {
            if let value = stored.object(forKey: key) as? NSObject {
                guard value is NSNumber || value is NSString else { return nil }
                // 布尔偏好经跨语言装箱后也要导出为 JSON true/false。
                data[key] = BackupPreferences.shared.toggles.contains(key) && value is NSNumber
                    ? NSNumber(value: stored.bool(forKey: key)) : value
            }
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: data),
              let text = String(data: bytes, encoding: .utf8) else { return nil }
        values = data
        encoded = text
    }

    func plan(_ changes: String?) -> [ConfigurationWrite]? {
        // 扫码只更新选中的凭据，不提交其他偏好。
        guard let changes else { return [] }
        let keys = BackupPreferences.shared.keys
        guard let patch = (try? JSONSerialization.jsonObject(with: Data(changes.utf8))) as? [String: NSObject],
              patch.keys.allSatisfy({ keys.contains($0) }),
              patch.values.allSatisfy({ $0 is NSNumber || $0 is NSString }) else { return nil }
        return keys.map { key in
            ConfigurationWrite.preference(key, prior: values[key], next: patch[key] ?? values[key])
        }
    }
}

private final class DeviceConfigurationVault: NSObject, ConfigurationVault {
    private var snapshot: (
        chat: ModelProfiles, transcription: ModelProfiles, search: ModelProfiles, preferences: LocalPreferences
    )?

    func readConfiguration() -> ConfigurationSnapshot? {
        snapshot = nil
        guard Bundle.main.bundleURL.pathExtension != "appex",
              let chat = ModelProfiles.load(.chat), let transcription = ModelProfiles.load(.transcription),
              let search = ModelProfiles.load(.search), let preferences = LocalPreferences()
        else { return nil }
        snapshot = (chat, transcription, search, preferences)
        return ConfigurationSnapshot(chat: chat.snapshot, transcription: transcription.snapshot, search: search.snapshot,
                                     preferences: preferences.encoded)
    }

    func saveConfiguration(update: ConfigurationUpdate) -> String? {
        defer { snapshot = nil }
        let stale = "本机设置已变化，请重新导入并确认。"
        guard let snapshot, Bundle.main.bundleURL.pathExtension != "appex" else { return stale }
        guard var chat = snapshot.chat.merging(update.chat, selecting: update.selectedChat, account: .chat),
              let transcription = snapshot.transcription.merging(
                update.transcription, selecting: update.selectedTranscription, account: .transcription
              ),
              let search = snapshot.search.merging(update.search, selecting: nil, account: .search),
              let preferences = snapshot.preferences.plan(update.preferences)
        else { return "部分配置无效，请检查配置来源后重试。" }
        if update.updateThinking { chat.chatThinkingLevel = update.thinkingLevel }
        if update.enableCostGuard { chat.enableCostGuard = true }

        func write(_ account: ModelProfiles.Account, _ original: ModelProfiles, _ next: ModelProfiles) -> ConfigurationWrite {
            ConfigurationWrite(prior: Optional(original), next: Optional(next), read: { ModelProfiles.load(account) }) {
                $0?.store(account) == true
            }
        }
        let models = [
            write(.chat, snapshot.chat, chat),
            write(.transcription, snapshot.transcription, transcription),
            write(.search, snapshot.search, search)
        ]
        switch ConfigurationWrite.commit(models + preferences) {
        case .success: return nil
        case .stale: return stale
        case .failed: return "无法保存配置，请解锁设备后重试。"
        case .incompleteRollback: return "部分配置未能恢复，请检查平台和阅读设置。"
        }
    }
}
