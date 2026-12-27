import BiliScriptKit
import Security
import SwiftUI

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

// 主应用和分享扩展共用一条钥匙串记录，模型列表和当前选择一起提交。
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

struct ModelSettings: View {
    @Environment(\.dismiss) private var dismiss
    @State private var profiles = ModelProfiles.load()
    let apply: (ModelProfiles) -> Void
    @State private var editing: Int?
    @State private var adding = false
    @State private var profile = ModelProfile()
    @State private var error: String?
    @State private var confirmingDelete = false
    @State private var probe: ModelProbe?
    @State private var probeID = UUID()
    @State private var available: [String] = []
    @State private var connected = false

    private var showingForm: Bool {
        adding || editing != nil || profiles?.items.isEmpty == true
    }

    var body: some View {
        NavigationStack {
            Form {
                if let profiles {
                    if showingForm {
                        Section("OpenAI 兼容服务") {
                            TextField("服务地址，例如 https://api.openai.com/v1", text: $profile.endpoint)
                                .keyboardType(.URL)
                                .accessibilityIdentifier("model-endpoint")
                                .onChange(of: profile.endpoint) { _, _ in profile.key = "" }
                            HStack {
                                TextField("模型名称", text: $profile.name).accessibilityIdentifier("model-name")
                                if !available.isEmpty {
                                    Menu("选择模型") {
                                        ForEach(available, id: \.self) { name in
                                            Button(name) { profile.name = name }
                                        }
                                    }
                                }
                            }
                            SecureField("API Key", text: $profile.key).accessibilityIdentifier("model-key")
                            Toggle("高用量任务先确认费用", isOn: Binding(
                                get: { profile.enableCostGuard ?? false },
                                set: { profile.enableCostGuard = $0 }
                            )).accessibilityIdentifier("model-cost-guard")
                            HStack {
                                Button("获取模型列表") { startProbe(list: true) }
                                Spacer()
                                Button(connected ? "连接成功" : "测试连接") { startProbe(list: false) }
                                if probe != nil { ProgressView() }
                            }
                            .buttonStyle(.borderless)
                            .disabled(probe != nil)
                        }
                        if let editing {
                            Button("删除模型", role: .destructive) { confirmingDelete = true }
                                .confirmationDialog("删除模型及其密钥？", isPresented: $confirmingDelete) {
                                    Button("确认删除", role: .destructive) {
                                        var next = profiles
                                        next.remove(at: editing)
                                        save(next)
                                    }
                                }
                        }
                    } else {
                        Section("对话和总结使用的模型") {
                            ForEach(profiles.items.indices, id: \.self) { index in
                                let item = profiles.items[index]
                                HStack {
                                    Button {
                                        var next = profiles
                                        next.selected = index
                                        save(next)
                                    } label: {
                                        HStack {
                                            VStack(alignment: .leading) {
                                                Text(item.name)
                                                Text(item.endpoint).font(.caption).foregroundStyle(.secondary)
                                            }
                                            Spacer()
                                            if profiles.selected == index {
                                                Image(systemName: "checkmark").accessibilityLabel("使用中")
                                            }
                                        }
                                    }
                                    .accessibilityIdentifier("select-model-\(index)")
                                    .accessibilityValue(profiles.selected == index ? "使用中" : "")
                                    Button("编辑") {
                                        profile = item
                                        editing = index
                                    }
                                    .accessibilityIdentifier("edit-model-\(index)")
                                }
                                .buttonStyle(.borderless)
                            }
                        }
                        Button("添加模型") { adding = true }
                    }
                } else {
                    Text("无法读取钥匙串，请解锁设备后重试。")
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .autocorrectionDisabled()
            .onChange(of: profile) { previous, current in
                cancelProbe()
                error = nil
                connected = false
                if current.endpoint != previous.endpoint || current.key != previous.key { available = [] }
            }
            .onDisappear { cancelProbe() }
            .textInputAutocapitalization(.never)
            .navigationTitle("模型设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                if showingForm, let profiles {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存并使用") {
                            saveProfile(in: profiles)
                        }
                    }
                }
            }
        }
    }

    private func normalizedProfile(requireName: Bool) -> ModelProfile? {
        guard let normalized = profile.normalized else {
            error = "请填写有效的 HTTPS 服务地址和密钥。"
            return nil
        }
        guard !requireName || !normalized.name.isEmpty else {
            error = "请填写或选择模型名称。"
            return nil
        }
        return normalized
    }

    private func cancelProbe() {
        probe?.cancel()
        probe = nil
    }

    private func startProbe(list: Bool) {
        guard probe == nil, let draft = normalizedProfile(requireName: !list) else { return }
        error = nil
        connected = false
        if list { available = [] }
        let id = UUID()
        probeID = id
        probe = ModelProbe(model: draft.model, listModels: list) { models in
            Task { @MainActor in
                guard probe != nil, probeID == id else { return }
                probe = nil
                guard let models else {
                    error = list ? "无法获取模型列表，请检查地址和密钥，或手动填写模型名称。" : "连接失败，请检查地址、密钥和模型名称。"
                    return
                }
                if list {
                    available = models
                    if models.isEmpty { error = "服务未返回可用模型，请手动填写模型名称。" }
                } else {
                    connected = true
                }
            }
        }
    }

    private func saveProfile(in profiles: ModelProfiles) {
        guard let normalized = normalizedProfile(requireName: true) else { return }
        var next = profiles
        next.save(normalized, at: editing)
        save(next)
    }

    private func save(_ value: ModelProfiles) {
        guard let profiles, ModelProfiles.load() == profiles else {
            error = "模型配置已变更或无法读取，请关闭设置再打开。"
            return
        }
        guard value.store() else {
            error = "钥匙串更新失败，请检查签名和钥匙串共享配置。"
            return
        }
        apply(value)
        dismiss()
    }
}
