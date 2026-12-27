import BiliScriptKit
import SwiftUI

@main
struct BiliScriptApp: App {
    var body: some Scene {
        WindowGroup {
            InboxView().preferredColorScheme(.light)
        }
    }
}

private struct InboxView: View {
    private enum Destination: Hashable {
        case video(InboxEntry)
        case sample
    }

    @Environment(\.scenePhase) private var phase
    @State private var entries: [InboxEntry] = []
    @State private var path: [Destination] = []
    @State private var input = ""
    @State private var error: String?
    @AppStorage("lastInboxDate") private var lastDate = 0.0

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    HStack {
                        TextField("粘贴 B 站视频链接或分享文字", text: $input)
                            .accessibilityIdentifier("video-link")
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .onSubmit(importLink)
                        Button("打开", action: importLink)
                            .buttonStyle(.borderless)
                            .disabled(input.isEmpty)
                    }
                    if let error { Text(error).foregroundStyle(.red) }
                }
                if entries.isEmpty {
                    ContentUnavailableView("还没有视频", systemImage: "tray",
                        description: Text("从哔哩哔哩分享视频到 BiliScript，或在上方粘贴链接。"))
                        .listRowBackground(Color.clear)
                } else {
                    ForEach(entries) { entry in
                        NavigationLink(value: Destination.video(entry)) {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(entry.link).lineLimit(2)
                                Text(entry.date, format: .dateTime.month().day().hour().minute())
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }.accessibilityIdentifier(entry.link)
                    }.onDelete(perform: remove)
                }
            }
            .navigationTitle("收件箱")
            .toolbar {
                NavigationLink("离线样本", value: Destination.sample)
            }
            .navigationDestination(for: Destination.self) { destination in
                Group {
                    switch destination {
                    case .sample: ReaderController(link: nil)
                    case .video(let entry): ReaderController(link: entry.link).id(entry.id)
                    }
                }.navigationBarTitleDisplayMode(.inline)
            }
        }
        .onChange(of: phase, initial: true) { _, current in
            if current == .active { refresh() }
        }
    }

    private func refresh() {
        do {
            entries = try Inbox().entries()
            if let latest = entries.first, latest.date.timeIntervalSince1970 > lastDate {
                lastDate = latest.date.timeIntervalSince1970
                path = [.video(latest)]
            }
        } catch {
            self.error = "无法读取收件箱，请检查应用组配置。"
        }
    }

    private func importLink() {
        guard let link = InboxEntry.videoLink(in: input) else {
            error = "请粘贴有效的 B 站视频链接或视频编号。"
            return
        }
        do {
            _ = try Inbox().save(link)
            input = ""
            error = nil
            refresh()
        } catch {
            self.error = "保存失败，请重试。"
        }
    }

    private func remove(_ indexes: IndexSet) {
        do {
            let inbox = try Inbox()
            for index in indexes { try inbox.remove(entries[index]) }
        } catch {
            self.error = "删除失败，请重试。"
        }
        refresh()
    }
}

private struct ReaderController: UIViewControllerRepresentable {
    let link: String?

    func makeUIViewController(context: Context) -> UIViewController {
        IosReaderKt.readerViewController(link: link)
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}
