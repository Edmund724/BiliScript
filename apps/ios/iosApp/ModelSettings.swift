import BiliScriptKit
import Security
import Foundation

struct ModelProfile: Codable, Equatable {
    var endpoint = ""
    var name = ""
    var key = ""
    var enableCostGuard: Bool?

    var model: ChatModel {
        ChatModel(baseUrl: endpoint, name: name, apiKey: key, enableCostGuard: enableCostGuard ?? false)
    }

    var normalized: ModelProfile? {
        let base = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URLComponents(string: base), url.scheme == "https",
              url.host?.isEmpty == false, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, let address = url.url?.absoluteString,
              !token.isEmpty, !token.contains(where: { $0.isWhitespace }) else { return nil }
        return ModelProfile(endpoint: address.replacing(/\/+$/, with: ""),
                            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                            key: token, enableCostGuard: enableCostGuard)
    }
}

// 主应用和分享扩展按用途共用钥匙串记录，模型列表和当前选择一起提交。
struct ModelProfiles: Codable, Equatable {
    var items: [ModelProfile] = []
    var selected: Int?

    var current: ModelProfile? {
        guard let selected, items.indices.contains(selected) else { return nil }
        return items[selected]
    }

    mutating func save(_ profile: ModelProfile, at index: Int?) {
        if let index {
            items[index] = profile
            selected = index
        } else {
            items.append(profile)
            selected = items.count - 1
        }
    }

    mutating func remove(at index: Int) {
        items.remove(at: index)
        if let selected {
            if selected == index { self.selected = nil }
            if selected > index { self.selected = selected - 1 }
        }
    }

    static func decode(_ data: Data) -> ModelProfiles? {
        let decoder = JSONDecoder()
        if let profiles = try? decoder.decode(ModelProfiles.self, from: data) {
            return profiles
        }
        // 旧版只有一个模型，首次编辑后再写入列表格式。
        guard let legacy = try? decoder.decode(ModelProfile.self, from: data) else { return nil }
        return ModelProfiles(items: [legacy], selected: 0)
    }

    enum Account: String { case chat, transcription }

    private static func query(_ account: Account) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "BiliScript",
            kSecAttrAccount as String: account.rawValue
        ]
        #if targetEnvironment(simulator)
        if let testID = ProcessInfo.processInfo.environment["BILISCRIPT_TEST_PROFILE"] {
            query[kSecAttrAccount as String] = "test-" + testID + (account == .chat ? "" : "-asr")
        }
        #else
        query[kSecAttrAccessGroup as String] = Bundle.main.object(forInfoDictionaryKey: "ModelGroup")
        #endif
        return query
    }

    static func load(_ account: Account = .chat) -> ModelProfiles? {
        var request = query(account)
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return ModelProfiles() }
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return decode(data)
    }

    func store(_ account: Account = .chat) -> Bool {
        let query = Self.query(account)
        if items.isEmpty {
            let status = SecItemDelete(query as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        guard let data = try? JSONEncoder().encode(self) else { return false }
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
