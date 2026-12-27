import BiliScriptKit
import SwiftUI

@main
struct BiliScriptApp: App {
    var body: some Scene {
        WindowGroup {
            ReaderController()
                .ignoresSafeArea()
        }
    }
}

private struct ReaderController: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        IosReaderKt.readerViewController(entry: AppleBridge(), archive: Library(), sharedLink: nil)
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}
