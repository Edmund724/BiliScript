import AVFoundation
import BiliScriptKit
import Foundation

final class AppleBridge: NSObject, VideoEntry, SpeechEntry, SearchEntry {
    private let finish: () -> Void

    init(finish: @escaping () -> Void = {}) {
        self.finish = finish
        super.init()
    }

    func normalizeLink(text: String) -> String? { VideoLink.extract(in: text) }

    func finishShare() { finish() }

    private let chat = ModelStore(.chat)
    private let speech = ModelStore(.transcription)
    private let synthesis = DeviceSpeechVault()
    private let search = ModelStore(.search)

    func speechVault() -> SpeechVault { synthesis }
    func searchServices() -> SearchVault { search }
    func models(transcription: Bool) -> ModelVault { transcription ? speech : chat }
    func audioSource() -> AudioSource { VideoAudio() }
    func frameSource(address: String) -> VideoFrameSource? {
        guard let url = URL(string: address) else { return nil }
        return try? ProgressiveMediaSource(url: url, kind: .video, configuration: .ephemeral)
    }
}

extension ProgressiveMediaSource: VideoFrameSource {}

private final class ModelStore: NSObject, SearchVault {
    private let account: ModelProfiles.Account

    init(_ account: ModelProfiles.Account) {
        self.account = account
        super.init()
    }

    private var loaded: ModelProfiles?

    // 网络线程只读取当前授权，不得推进设置编辑器用于并发写入检查的版本。
    func requestModels() -> SavedModels? { ModelStore(account).readModels() }

    func readModels() -> SavedModels? {
        let share = Bundle.main.bundleURL.pathExtension == "appex"
        guard !share || account == .chat else { return nil }
        loaded = ModelProfiles.load(account)
        guard let loaded else { return nil }
        let references: [ChatModel] = account == .transcription
            ? ModelProfiles.load(.chat)?.items.filter { $0.presetId == "deepseek" }.map(\.model) ?? []
            : []
        let search: SearchSnapshot?
        if account == .search {
            search = loaded.searchSnapshot
        } else if account == .chat && !share {
            search = ModelProfiles.load(.search)?.searchSnapshot
        } else {
            search = nil
        }
        return SavedModels(items: loaded.items.map(\.model), selected: Int32(loaded.selected ?? -1),
                           references: references, search: search, chatThinkingLevel: loaded.chatThinkingLevel,
                           automaticRecognition: account == .transcription && loaded.automaticRecognition == true,
                           enableCostGuard: account == .chat && loaded.enableCostGuard == true)
    }

    private func draft(_ input: ModelInput) -> ModelProfile? {
        guard let loaded, ModelProfiles.load(account) == loaded else { return nil }
        let index = Int(input.position)
        guard index == -1 || loaded.items.indices.contains(index) else { return nil }
        let original = index >= 0 ? loaded.items[index] : nil
        let identifier = input.providerId
        guard !loaded.items.indices.contains(where: { $0 != index && loaded.items[$0].providerId == identifier })
        else { return nil }
        if input.clearSavedKey {
            guard let current = original?.model,
                  input.canClearKey(current: current, transcription: account == .transcription) else { return nil }
        }
        return ModelProfile.draft(input, original: original, account: account)
    }

    func previewModel(input: ModelInput) -> ChatModel? { draft(input)?.model }

    private func commit(_ updated: ModelProfiles) -> Bool {
        guard let loaded, ModelProfiles.load(account) == loaded, updated.store(account) else { return false }
        self.loaded = updated
        return true
    }

    func saveModel(input: ModelInput, updateCostGuard: Bool, preserveSelection: Bool) -> Bool {
        guard var next = loaded, let profile = draft(input) else { return false }
        if account != .search {
            guard !profile.name.isEmpty || (account == .transcription && input.wireProtocol == "deepseek-asr"),
                  profile.models?.contains(profile.name) == true else { return false }
        }
        let current = next.selected
        let keepCurrent = preserveSelection && next.current != nil && current != Int(input.position)
        next.save(profile, at: input.position == -1 ? nil : Int(input.position))
        if keepCurrent { next.selected = current }
        if account == .chat && updateCostGuard { next.enableCostGuard = input.enableCostGuard }
        if account == .transcription && next.automaticRecognition == true { next.selected = nil }
        if account == .search {
            next.selected = current
            if current == Int(input.position) && !profile.available {
                next.selected = nil
                next.webSearchEnabled = false
                next.allowPaidSearchProviders = false
            }
        }
        return commit(next)
    }

    func setCostGuard(enabled: Bool) -> Bool {
        guard account == .chat, var next = loaded else { return false }
        next.enableCostGuard = enabled
        return commit(next)
    }

    func selectModel(position: Int32) -> Bool {
        let index = Int(position)
        guard var next = loaded else { return false }
        if account == .transcription && index == -1 {
            next.automaticRecognition = true
            next.selected = nil
            return commit(next)
        }
        guard next.items.indices.contains(index), next.items[index].available else { return false }
        next.automaticRecognition = nil
        next.selected = index
        return commit(next)
    }

    func setModelEnabled(providerId: String, enabled: Bool) -> Bool {
        guard var next = loaded,
              let index = next.items.firstIndex(where: { $0.providerId == providerId }) else { return false }
        if next.items[index].available != enabled { next.items[index].revision = UUID().uuidString }
        next.items[index].enabled = enabled
        guard !enabled || next.items[index].available else { return false }
        if !enabled && next.selected == index {
            next.selected = nil
            if account == .search {
                next.webSearchEnabled = false
                next.allowPaidSearchProviders = false
            }
        } else if enabled && next.selected == nil && account == .chat {
            next.selected = index
        }
        return commit(next)
    }

    func selectChatChoice(providerId: String, model: String, thinkingLevel: String?) -> Bool {
        guard account == .chat, var next = loaded, !model.isEmpty,
              let index = next.items.firstIndex(where: { $0.providerId == providerId }),
              next.items[index].available,
              (next.items[index].models ?? [next.items[index].name]).contains(model) else { return false }
        next.selected = index
        next.items[index].name = model
        next.chatThinkingLevel = thinkingLevel
        return commit(next)
    }

    func removeModel(position: Int32) -> Bool {
        let index = Int(position)
        guard var next = loaded, next.items.indices.contains(index) else { return false }
        if account == .search && next.selected == index {
            next.webSearchEnabled = false
            next.allowPaidSearchProviders = false
        }
        next.remove(at: index)
        return commit(next)
    }

    func updateSearch(enabled: Bool, activeId: String, allowPaid: Bool, defaults: [ModelInput]) -> Bool {
        guard account == .search, var next = loaded else { return false }
        if next.webSearchEnabled == nil && next.items.isEmpty {
            for item in defaults {
                guard !item.requiresKey && item.replacementKey.isEmpty,
                      let profile = ModelProfile.draft(item, original: nil, account: .search) else { return false }
                next.items.append(profile)
            }
        }
        let active = next.items.firstIndex { $0.providerId == activeId && $0.available }
        guard activeId.isEmpty || active != nil else { return false }
        next.selected = active
        next.webSearchEnabled = enabled
        next.allowPaidSearchProviders = enabled && allowPaid
        if next != loaded { next.searchRevision = UUID().uuidString }
        return commit(next)
    }
}
