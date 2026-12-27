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
    private(set) var session: VideoSession?
    private var currentLink: String?
    private(set) var text: String?
    private var pending: Destination?

    deinit { session?.close() }

    func reset() {
        session?.close()
        session = nil
        currentLink = nil
        text = nil
        pending = nil
        error = nil
        loading = false
    }

    func open(_ input: String, destination: Destination? = nil) {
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
        error = nil
        loading = true
        let current = VideoSession(link: link)
        session = current
        let id = ObjectIdentifier(current)
        current.prepare { [weak self] text, error in
            Task { @MainActor in
                guard let self, let session = self.session, ObjectIdentifier(session) == id else { return }
                self.loading = false
                self.text = text
                if let error {
                    self.reset()
                    self.error = error
                } else {
                    self.present()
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
    @State private var conversationTrack: String?
    @State private var profiles = ModelProfiles.load()
    @State private var settingsSnapshot: ModelProfiles?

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
                        .onChange(of: input) { _, _ in flow.reset() }
                }
                VStack(spacing: 12) {
                    Button {
                        flow.open(sharedLink ?? input, destination: .share)
                    } label: {
                        Label("分享给其他 App", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("forward")
                    Button {
                        conversationTrack = nil
                        flow.open(sharedLink ?? input, destination: .chat)
                    } label: {
                        Label("在 BiliScript 对话", systemImage: "bubble.left.and.bubble.right").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("chat")
                }
                .controlSize(.large)
                .disabled(sharedLink == nil && input.isEmpty)
                if flow.loading {
                    ProgressView("正在读取字幕…")
                }
                if let error = flow.error {
                    Text(error).foregroundStyle(.red).accessibilityIdentifier("video-error")
                }
                if let library {
                    LibraryList(library: library) { video, track in
                        conversationTrack = track
                        flow.open(video.url, destination: .chat)
                    }
                    .onAppear { library.refresh() }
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
            if let sharedLink, flow.session == nil { flow.open(sharedLink) }
        }
        .sheet(isPresented: $editingModel, onDismiss: { settingsSnapshot = nil }) {
            ModelSettings(profiles: settingsSnapshot) { profiles = $0 }
        }
        .sheet(isPresented: $flow.sharing) {
            if let text = flow.text {
                ShareSheet(text: text, finish: finish)
            }
        }
    }

    private var modelButton: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button("模型") {
                settingsSnapshot = ModelProfiles.load()
                editingModel = true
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
