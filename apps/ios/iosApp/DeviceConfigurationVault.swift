import BiliScriptKit
import Foundation

extension AppleBridge: ConfigurationEntry {
    func configurationVault() -> ConfigurationVault { DeviceConfigurationVault() }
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
        }
        return updated
    }
}

private final class DeviceConfigurationVault: NSObject, ConfigurationVault {
    private var snapshot: (chat: ModelProfiles, transcription: ModelProfiles)?

    func readConfiguration() -> ConfigurationSnapshot? {
        snapshot = nil
        guard Bundle.main.bundleURL.pathExtension != "appex",
              let chat = ModelProfiles.load(.chat), let transcription = ModelProfiles.load(.transcription)
        else { return nil }
        snapshot = (chat, transcription)
        return ConfigurationSnapshot(chat: chat.snapshot, transcription: transcription.snapshot)
    }

    func saveConfiguration(update: ConfigurationUpdate) -> String? {
        defer { snapshot = nil }
        let stale = "本机设置已变化，请重新导入并确认。"
        let failure = "无法写入钥匙串，请解锁设备后重试。"
        guard let snapshot, Bundle.main.bundleURL.pathExtension != "appex" else { return stale }
        guard let chat = snapshot.chat.merging(update.chat, selecting: update.selectedChat, account: .chat),
              let transcription = snapshot.transcription.merging(
                update.transcription, selecting: update.selectedTranscription, account: .transcription
              ) else { return "部分平台设置无效，请检查配置来源后重试。" }

        guard ModelProfiles.load(.chat) == snapshot.chat,
              ModelProfiles.load(.transcription) == snapshot.transcription else { return stale }
        let chatChanged = chat != snapshot.chat
        if chatChanged && !chat.store(.chat) { return failure }
        guard transcription != snapshot.transcription else { return nil }
        let valid = ModelProfiles.load(.transcription) == snapshot.transcription
        if valid && transcription.store(.transcription) { return nil }

        // 钥匙串按用途分项保存。只撤回本次写入，保留其它会话在此期间的变更。
        if chatChanged {
            guard ModelProfiles.load(.chat) == chat, snapshot.chat.store(.chat) else {
                return "转写设置未写入，AI 设置可能已更新，请检查两项设置。"
            }
        }
        return valid ? failure : stale
    }
}
