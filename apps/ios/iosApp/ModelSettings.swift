import BiliScriptKit
import Security
import SwiftUI

struct ModelProfile: Codable {
    var endpoint = ""
    var name = ""
    var key = ""

    var model: ChatModel {
        ChatModel(baseUrl: endpoint, name: name, apiKey: key)
    }

    // 主应用和分享扩展只共享模型配置。密钥与服务地址作为同一条钥匙串记录更新。
    private static var query: [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "BiliScript",
            kSecAttrAccount as String: "chat"
        ]
        #if !targetEnvironment(simulator)
        query[kSecAttrAccessGroup as String] = Bundle.main.object(forInfoDictionaryKey: "ModelGroup")
        #endif
        return query
    }

    static func load() -> ModelProfile? {
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(ModelProfile.self, from: data)
    }

    static func store(_ profile: ModelProfile?) -> Bool {
        guard let profile else {
            let status = SecItemDelete(query as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        guard let data = try? JSONEncoder().encode(profile) else { return false }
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

struct ModelSettings: View {
    @Environment(\.dismiss) private var dismiss
    @State var profile: ModelProfile
    let apply: (ModelProfile?) -> Void
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("OpenAI 兼容服务") {
                    TextField("服务地址，例如 https://api.openai.com/v1", text: $profile.endpoint)
                        .keyboardType(.URL)
                        .onChange(of: profile.endpoint) { _, _ in profile.key = "" }
                    TextField("模型名称", text: $profile.name)
                    SecureField("API Key", text: $profile.key)
                }
                if let error { Text(error).foregroundStyle(.red) }
                Section {
                    Button("清除配置", role: .destructive) { save(nil) }
                }
            }
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .navigationTitle("模型设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let base = profile.endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
                        let name = profile.name.trimmingCharacters(in: .whitespacesAndNewlines)
                        let key = profile.key.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard let url = URLComponents(string: base), url.scheme == "https",
                              url.host?.isEmpty == false, url.user == nil, url.password == nil,
                              url.query == nil, url.fragment == nil, let address = url.url?.absoluteString,
                              !name.isEmpty, !key.isEmpty, !key.contains(where: { $0.isWhitespace }) else {
                            error = "请填写有效的 HTTPS 服务地址、模型名称和密钥。"
                            return
                        }
                        save(ModelProfile(endpoint: address.replacing(/\/+$/, with: ""), name: name, key: key))
                    }
                }
            }
        }
    }

    private func save(_ value: ModelProfile?) {
        guard ModelProfile.store(value) else {
            error = "钥匙串更新失败，请检查签名和钥匙串共享配置。"
            return
        }
        apply(value)
        dismiss()
    }
}
