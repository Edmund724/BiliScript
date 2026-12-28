import BiliScriptKit
import Foundation
import SwiftUI

@main
struct BiliScriptApp: App {
    init() {
        DeviceTaskActivity.shared.install()
    }

    var body: some Scene {
        WindowGroup {
            ReaderController()
                .ignoresSafeArea()
        }
    }
}

private struct ReaderController: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        let offline = ProcessInfo.processInfo.arguments.contains("-OfflineSample")
        let library = Library(inMemory: offline)
        return IosReaderKt.readerViewController(entry: AppleBridge(), archive: library, sharedLink: nil)
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}
