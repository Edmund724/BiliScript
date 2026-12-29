import BiliScriptKit
import Security
import Foundation

struct ModelProfile: Codable, Equatable {
    var endpoint = ""
    var name = ""
    var key = ""
    var enableCostGuard: Bool?
    var providerId: String?
    var providerName: String?
    var presetId: String?
    var wireProtocol: String?
    var models: [String]?
    var enabled: Bool?
    var requiresKey: Bool?
    var supportsTimestamps: Bool?
    var revision: String?

    var available: Bool { enabled != false && (requiresKey == false || !key.isEmpty) }

    var model: ChatModel {
        ChatModel(baseUrl: endpoint, name: name, apiKey: key, enableCostGuard: false,
                  providerId: providerId ?? "ios-model", providerName: providerName ?? name,
                  presetId: presetId ?? "custom", protocol: wireProtocol ?? "openai",
                  models: models ?? [name], enabled: available, requiresKey: requiresKey ?? true,
                  supportsTimestamps: supportsTimestamps ?? true, revision: revision)
    }

    static func draft(_ input: ModelInput, original: ModelProfile?, account: ModelProfiles.Account) -> ModelProfile? {
        let identifier = input.providerId
        guard !identifier.isEmpty, original == nil || original?.providerId == identifier else { return nil }
        let legacyProtocol = account == .transcription ? "openai-transcriptions" : "openai"
        let oldProtocol = original?.wireProtocol ?? legacyProtocol
        let sameProtocol = oldProtocol == input.wireProtocol ||
            (account == .transcription && oldProtocol == "openai" && input.wireProtocol == legacyProtocol)
        let reuseKey = input.replacementKey.isEmpty && original?.endpoint == input.endpoint && sameProtocol &&
            (original?.presetId ?? "custom") == input.presetId
        let retainGrant = reuseKey && !input.clearSavedKey && original?.available == input.enabled &&
            (original?.requiresKey ?? true) == input.requiresKey
        return ModelProfile(endpoint: input.endpoint, name: input.name,
                            key: reuseKey ? original?.key ?? "" : input.replacementKey,
                            providerId: identifier,
                            providerName: input.providerName, presetId: input.presetId,
                            wireProtocol: input.wireProtocol, models: input.models,
                            enabled: input.enabled, requiresKey: input.requiresKey,
                            supportsTimestamps: input.supportsTimestamps,
                            revision: retainGrant ? original?.revision : UUID().uuidString).normalized
    }

    var normalized: ModelProfile? {
        let base = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URLComponents(string: base), url.scheme == "https",
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, let address = url.url?.absoluteString,
              enabled == false || requiresKey == false || !token.isEmpty,
              !token.contains(where: { $0.isWhitespace }), token.rangeOfCharacter(from: .controlCharacters) == nil
        else { return nil }
        var profile = self
        profile.endpoint = address.replacing(/\/+$/, with: "")
        profile.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        profile.key = token
        return profile
    }
}

// 主应用和分享扩展按用途共用钥匙串记录，模型列表和当前选择一起提交。
struct ModelProfiles: Codable, Equatable {
    var items: [ModelProfile] = []
    var selected: Int?
    var webSearchEnabled: Bool?
    var allowPaidSearchProviders: Bool?
    var searchRevision: String?
    var chatThinkingLevel: String?
    var automaticRecognition: Bool?
    var enableCostGuard: Bool?

    var searchSnapshot: SearchSnapshot? {
        guard let webSearchEnabled else { return nil }
        return SearchSnapshot(items: items.map(\.model), enabled: webSearchEnabled && (selected == nil || current != nil),
                              activeId: current?.providerId ?? "", allowPaid: allowPaidSearchProviders ?? false,
                              revision: searchRevision)
    }

    var current: ModelProfile? {
        guard let selected, items.indices.contains(selected), items[selected].available else { return nil }
        return items[selected]
    }

    mutating func save(_ profile: ModelProfile, at index: Int?) {
        if let index {
            items[index] = profile
            if profile.available { selected = index }
            else if selected == index { selected = nil }
        } else {
            items.append(profile)
            if profile.available { selected = items.count - 1 }
        }
    }

    mutating func remove(at index: Int) {
        items.remove(at: index)
        if let selected {
            if selected == index { self.selected = nil }
            if selected > index { self.selected = selected - 1 }
        }
    }

    static func decode(_ data: Data, account: Account = .chat) -> ModelProfiles? {
        let decoder = JSONDecoder()
        var profiles: ModelProfiles
        if let saved = try? decoder.decode(ModelProfiles.self, from: data) {
            profiles = saved
        } else if let legacy = try? decoder.decode(ModelProfile.self, from: data) {
            profiles = ModelProfiles(items: [legacy], selected: 0)
        } else {
            return nil
        }
        // 旧账户即使暂时停用，也要保留用户已开启的保护。迁移后只有全局开关生效。
        if account == .chat {
            if profiles.enableCostGuard == nil && profiles.items.contains(where: { $0.enableCostGuard == true }) {
                profiles.enableCostGuard = true
            }
            for index in profiles.items.indices {
                profiles.items[index].enableCostGuard = nil
            }
        }
        // 旧记录首次编辑前也需有稳定标识，以便跨进程保存前比较读取的完整版本。
        for index in profiles.items.indices where profiles.items[index].providerId == nil {
            profiles.items[index].providerId = account == .transcription && index == 0
                ? "ios-transcription" : "ios-model-\(index + 1)"
        }
        return profiles
    }

    enum Account: String { case chat, transcription, speech, search }

    fileprivate static func query(_ account: Account) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "BiliScript",
            kSecAttrAccount as String: account.rawValue
        ]
        #if targetEnvironment(simulator)
        if let testID = ProcessInfo.processInfo.environment["BILISCRIPT_TEST_PROFILE"] {
            let suffix = account == .chat ? "" : account == .transcription ? "-asr" : "-" + account.rawValue
            query[kSecAttrAccount as String] = "test-" + testID + suffix
        }
        #else
        query[kSecAttrAccessGroup as String] = Bundle.main.object(forInfoDictionaryKey: "ModelGroup")
        #endif
        return query
    }

    fileprivate static func read(_ account: Account) -> Data? {
        var request = query(account)
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return Data() }
        guard status == errSecSuccess else { return nil }
        return result as? Data
    }

    static func load(_ account: Account = .chat) -> ModelProfiles? {
        guard let data = read(account) else { return nil }
        return data.isEmpty ? ModelProfiles() : decode(data, account: account)
    }

    func store(_ account: Account = .chat) -> Bool {
        let query = Self.query(account)
        if items.isEmpty && account != .search && chatThinkingLevel == nil && automaticRecognition != true && enableCostGuard == nil {
            let status = SecItemDelete(query as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        guard let data = try? JSONEncoder().encode(self) else { return false }
        return Self.write(query, data)
    }

    fileprivate static func write(_ query: [String: Any], _ data: Data) -> Bool {
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            return SecItemAdd(query.merging(attributes) { _, value in value } as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }
}

final class DeviceSpeechVault: NSObject, SpeechVault {
    private var loaded: Data?

    func readSpeech() -> String? {
        guard Bundle.main.bundleURL.pathExtension != "appex" else { return nil }
        loaded = ModelProfiles.read(.speech)
        guard let loaded else { return nil }
        return loaded.isEmpty ? "{}" : String(data: loaded, encoding: .utf8)
    }

    func requestSpeech() -> String? { DeviceSpeechVault().readSpeech() }

    func saveSpeech(data: String) -> Bool {
        let bytes = Data(data.utf8)
        guard Bundle.main.bundleURL.pathExtension != "appex",
              let loaded, ModelProfiles.read(.speech) == loaded,
              (try? JSONSerialization.jsonObject(with: bytes)) is [String: Any],
              ModelProfiles.write(ModelProfiles.query(.speech), bytes) else { return false }
        self.loaded = bytes
        return true
    }
}
