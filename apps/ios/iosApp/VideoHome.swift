import BiliScriptKit
import SwiftUI

private enum Destination {
    case chat, share
}

@MainActor
private final class VideoFlow: ObservableObject {
    @Published var reading = false
    @Published var sharing = false
    @Published var loading = false
    @Published var error: String?
    @Published var progress: String?
    @Published var canTranscribe = false
    private(set) var session: VideoSession?
    private var currentLink: String?
    private(set) var text: String?
    private var pending: Destination?

    deinit { session?.close() }

    func reset() {
        progress = nil
        canTranscribe = false
        session?.close()
        session = nil
        currentLink = nil
        text = nil
        pending = nil
        error = nil
        loading = false
    }

    func open(_ input: String, archive: Library?, destination: Destination? = nil) {
        guard let link = VideoLink.extract(in: input) else {
            error = "请粘贴有效的 B 站视频链接或视频编号。"
            return
        }
        if currentLink != link { reset() }
        currentLink = link
        pending = destination
        if text != nil {
            present()
            return
        }
        if loading { return }
        session?.close()
        canTranscribe = false
        error = nil
        loading = true
        let current = VideoSession(link: link)
        session = current
        let id = ObjectIdentifier(current)
        current.prepare(archive: archive) { [weak self] text, error in
            Task { @MainActor in
                guard let self, let session = self.session, ObjectIdentifier(session) == id else { return }
                self.loading = false
                self.text = text
                if let error {
                    if session.canTranscribe {
                        self.canTranscribe = true
                    } else {
                        self.reset()
                    }
                    self.error = error
                } else {
                    self.present()
                }
            }
        }
    }

    func transcribe(_ service: ChatModel) {
        guard let session, canTranscribe, progress == nil else { return }
        let id = ObjectIdentifier(session)
        progress = "正在获取音轨…"
        error = nil
        session.transcribe(service: service, audio: VideoAudio()) { [weak self] message in
            Task { @MainActor in
                guard let self, let current = self.session, ObjectIdentifier(current) == id,
                      self.progress != nil else { return }
                self.progress = message
            }
        } completion: { [weak self] text, error in
            Task { @MainActor in
                guard let self, let current = self.session, ObjectIdentifier(current) == id else { return }
                self.progress = nil
                self.text = text
                self.canTranscribe = current.canTranscribe
                if text != nil {
                    self.present()
                } else {
                    self.error = error ?? "已停止转写。"
                }
            }
        }
    }

    private func present() {
        switch pending {
        case .chat: reading = true
        case .share: sharing = true
        case nil: break
        }
        pending = nil
    }
}

struct VideoHome: View {
    @Environment(\.scenePhase) private var scenePhase
    var sharedLink: String?
    var library: Library?
    var finish: (() -> Void)?
    @StateObject private var flow = VideoFlow()
    @State private var input = ""
    @State private var editingModel = false
    @State private var confirmingTranscription = false
    @State private var conversationTrack: String?
    @State private var profiles = ModelProfiles.load()

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                if sharedLink == nil {
                    TextField("粘贴 B 站链接、分享文字或 BV / av 号", text: $input, axis: .vertical)
                        .lineLimit(1...4)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("video-link")
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(flow.progress != nil)
                        .onChange(of: input) { _, _ in flow.reset() }
                }
                VStack(spacing: 12) {
                    Button {
                        flow.open(sharedLink ?? input, archive: library, destination: .share)
                    } label: {
                        Label("分享给其他 App", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("forward")
                    Button {
                        conversationTrack = nil
                        flow.open(sharedLink ?? input, archive: library, destination: .chat)
                    } label: {
                        Label("在 BiliScript 对话", systemImage: "bubble.left.and.bubble.right").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("chat")
                }
                .controlSize(.large)
                .disabled(flow.progress != nil || (sharedLink == nil && input.isEmpty))
                if flow.loading {
                    ProgressView("正在读取字幕…")
                }
                if let error = flow.error {
                    Text(error).foregroundStyle(.red).accessibilityIdentifier("video-error")
                }
                if let progress = flow.progress {
                    ProgressView(progress)
                    Button("停止转写", role: .destructive) { flow.session?.stop() }
                } else if flow.canTranscribe && sharedLink == nil {
                    Button("语音转写") { confirmingTranscription = true }
                }
                if let library {
                    LibraryList(library: library) { video, track in
                        conversationTrack = track
                        flow.open(video.url, archive: library, destination: .chat)
                    }
                    .onAppear { library.refresh() }
                    .disabled(flow.progress != nil)
                }
            }
            .padding(24)
            .navigationTitle("BiliScript")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let finish {
                    ToolbarItem(placement: .cancellationAction) { Button("取消", action: finish) }
                }
                modelButton
            }
            .navigationDestination(isPresented: $flow.reading) {
                if let session = flow.session {
                    ReaderController(session: session, model: profiles?.current?.model, archive: library, track: conversationTrack)
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar { modelButton }
                }
            }
        }
        .preferredColorScheme(.light)
        .onChange(of: flow.reading) { _, reading in
            if !reading, let library {
                flow.reset()
                library.refresh()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            // 在后台时，另一个入口可能已更换或清除共享的模型配置。
            if phase == .active { profiles = ModelProfiles.load() }
        }
        .task {
            if let sharedLink, flow.session == nil { flow.open(sharedLink, archive: nil) }
        }
        .sheet(isPresented: $editingModel) {
            ModelSettings { profiles = $0 }
        }
        .sheet(isPresented: $confirmingTranscription) {
            TranscriptionForm(start: flow.transcribe)
        }
        .sheet(isPresented: $flow.sharing) {
            if let text = flow.text {
                ShareSheet(text: text, finish: finish)
            }
        }
    }

    private var modelButton: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button("模型") { editingModel = true }
        }
    }
}

private struct TranscriptionForm: View {
    @Environment(\.dismiss) private var dismiss
    @State private var profile = ModelProfile(name: "whisper-1")
    @State private var saved: ModelProfile?
    @State private var error: String?
    let start: (ChatModel) -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section("OpenAI 兼容语音识别服务") {
                    TextField("HTTPS 基础地址（含 /v1）", text: $profile.endpoint)
                        .keyboardType(.URL)
                        .onChange(of: profile.endpoint) { _, value in
                            if let saved, value != saved.endpoint, profile.key == saved.key {
                                profile.key = ""
                            }
                        }
                    TextField("语音模型", text: $profile.name)
                    SecureField("API Key", text: $profile.key)
                }
                Section {
                    Button("确认上传并转写") {
                        guard let service = profile.normalized, !service.name.isEmpty else {
                            error = "请填写有效的 HTTPS 地址、语音模型和密钥。"
                            return
                        }
                        guard ModelProfiles(items: [service], selected: 0).store(.transcription) else {
                            error = "无法保存语音模型，请解锁设备后重试。"
                            return
                        }
                        dismiss()
                        start(service.model)
                    }
                } header: {
                    Text("当前分 P 的音频将分段上传到以上服务，可能产生费用。密钥保存在本机钥匙串。")
                }
                if saved != nil {
                    Button("删除语音模型", role: .destructive) {
                        if ModelProfiles().store(.transcription) {
                            saved = nil
                            profile = ModelProfile(name: "whisper-1")
                            error = nil
                        } else {
                            error = "删除失败，请解锁设备后重试。"
                        }
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .navigationTitle("语音转写")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
            }
            .onAppear {
                saved = ModelProfiles.load(.transcription)?.current
                if let saved { profile = saved }
            }
        }
    }
}

struct ReaderController: UIViewControllerRepresentable {
    let session: VideoSession?
    let model: ChatModel?
    var archive: ReadingArchive?
    var track: String?

    func makeCoordinator() -> VideoSession {
        session ?? VideoSession(link: nil)
    }

    func makeUIViewController(context: Context) -> UIViewController {
        context.coordinator.configure(model: model)
        return context.coordinator.readerViewController(archive: archive, track: track)
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        context.coordinator.configure(model: model)
    }

    static func dismantleUIViewController(_ controller: UIViewController, coordinator: VideoSession) {
        coordinator.stop()
    }
}

private struct ShareSheet: UIViewControllerRepresentable {
    let text: String
    let finish: (() -> Void)?

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, completed, _, _ in
            if completed { finish?() }
        }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
