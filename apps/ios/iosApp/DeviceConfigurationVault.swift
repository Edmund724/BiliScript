import BiliScriptKit
import Foundation

extension AppleBridge: ConfigurationEntry {
    func configurationVault() -> ConfigurationVault { DeviceConfigurationVault() }
    func credentialReceiver() -> CredentialReceiver? { DeviceCredentialReceiver.generate() }
}

private extension ModelProfiles {
    var snapshot: SavedModels {
        SavedModels(items: items.map(\.model), selected: Int32(selected ?? -1), references: [])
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

private final class DeviceConfigurationVault: NSObject, ConfigurationVault {
    private var snapshot: (chat: ModelProfiles, transcription: ModelProfiles, search: ModelProfiles)?

    func readConfiguration() -> ConfigurationSnapshot? {
        snapshot = nil
        guard Bundle.main.bundleURL.pathExtension != "appex",
              let chat = ModelProfiles.load(.chat), let transcription = ModelProfiles.load(.transcription),
              let search = ModelProfiles.load(.search)
        else { return nil }
        snapshot = (chat, transcription, search)
        return ConfigurationSnapshot(chat: chat.snapshot, transcription: transcription.snapshot, search: search.snapshot)
    }

    func saveConfiguration(update: ConfigurationUpdate) -> String? {
        defer { snapshot = nil }
        let stale = "本机设置已变化，请重新导入并确认。"
        let failure = "无法写入钥匙串，请解锁设备后重试。"
        guard let snapshot, Bundle.main.bundleURL.pathExtension != "appex" else { return stale }
        guard let chat = snapshot.chat.merging(update.chat, selecting: update.selectedChat, account: .chat),
              let transcription = snapshot.transcription.merging(
                update.transcription, selecting: update.selectedTranscription, account: .transcription
              ),
              let search = snapshot.search.merging(update.search, selecting: nil, account: .search)
        else { return "部分平台设置无效，请检查配置来源后重试。" }

        typealias Change = (account: ModelProfiles.Account, prior: ModelProfiles, next: ModelProfiles)
        let groups: [Change] = [(.chat, snapshot.chat, chat), (.transcription, snapshot.transcription, transcription),
                                (.search, snapshot.search, search)]
        let changes = groups.filter { $0.prior != $0.next }
        guard changes.allSatisfy({ ModelProfiles.load($0.account) == $0.prior }) else { return stale }
        for (index, item) in changes.enumerated() {
            let valid = ModelProfiles.load(item.account) == item.prior
            if valid && item.next.store(item.account) { continue }

            // 钥匙串按用途分项保存。只撤回本次写入，保留其它会话在此期间的变更。
            var restored = true
            for written in changes[..<index].reversed() {
                if ModelProfiles.load(written.account) != written.next || !written.prior.store(written.account) {
                    restored = false
                }
            }
            if !restored { return "部分配置未能恢复，请检查 AI、转写和搜索设置。" }
            return valid ? failure : stale
        }
        return nil
    }
}
