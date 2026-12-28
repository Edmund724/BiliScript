import BiliScriptKit
import Foundation

final class AppleBridge: NSObject, VideoEntry, SpeechEntry {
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

    func speechVault() -> SpeechVault { synthesis }
    func models(transcription: Bool) -> ModelVault { transcription ? speech : chat }
    func audioSource() -> AudioSource { VideoAudio() }
}

private final class ModelStore: NSObject, ModelVault {
    private let account: ModelProfiles.Account

    init(_ account: ModelProfiles.Account) {
        self.account = account
        super.init()
    }

    private var loaded: ModelProfiles?

    func readModels() -> SavedModels? {
        loaded = ModelProfiles.load(account)
        guard let loaded else { return nil }
        return SavedModels(items: loaded.items.map(\.model), selected: Int32(loaded.selected ?? -1))
    }

    private func draft(_ input: ModelInput) -> ModelProfile? {
        guard let loaded, ModelProfiles.load(account) == loaded else { return nil }
        let index = Int(input.position)
        guard index == -1 || loaded.items.indices.contains(index) else { return nil }
        let original = index >= 0 ? loaded.items[index] : nil
        let identifier = account == .transcription ? original?.providerId ?? input.providerId : input.providerId
        guard !identifier.isEmpty,
              original == nil || original?.providerId == identifier,
              !loaded.items.indices.contains(where: { $0 != index && loaded.items[$0].providerId == identifier })
        else { return nil }
        let reuseKey = input.replacementKey.isEmpty && original?.endpoint == input.endpoint &&
            (original?.wireProtocol ?? "openai") == input.wireProtocol &&
            (original?.presetId ?? "custom") == input.presetId
        return ModelProfile(endpoint: input.endpoint, name: input.name,
                            key: reuseKey ? original?.key ?? "" : input.replacementKey,
                            enableCostGuard: input.enableCostGuard, providerId: identifier,
                            providerName: input.providerName, presetId: input.presetId,
                            wireProtocol: input.wireProtocol, models: input.models,
                            enabled: input.enabled, requiresKey: input.requiresKey).normalized
    }

    func previewModel(input: ModelInput) -> ChatModel? { draft(input)?.model }

    private func commit(_ updated: ModelProfiles) -> Bool {
        guard let loaded, ModelProfiles.load(account) == loaded, updated.store(account) else { return false }
        self.loaded = updated
        return true
    }

    func saveModel(input: ModelInput) -> Bool {
        guard var next = loaded, let profile = draft(input), !profile.name.isEmpty,
              profile.models?.contains(profile.name) == true else { return false }
        next.save(profile, at: input.position == -1 ? nil : Int(input.position))
        return commit(next)
    }

    func selectModel(position: Int32) -> Bool {
        let index = Int(position)
        guard var next = loaded, next.items.indices.contains(index), next.items[index].enabled != false else { return false }
        next.selected = index
        return commit(next)
    }

    func removeModel(position: Int32) -> Bool {
        let index = Int(position)
        guard var next = loaded, next.items.indices.contains(index) else { return false }
        next.remove(at: index)
        return commit(next)
    }
}
