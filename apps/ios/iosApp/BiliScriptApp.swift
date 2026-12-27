import BiliScriptKit
import SwiftUI

@main
struct BiliScriptApp: App {
    var body: some Scene {
        WindowGroup {
            ReaderController()
                .ignoresSafeArea()
                .preferredColorScheme(.light)
        }
    }
}

private struct ReaderController: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        IosReaderKt.readerViewController()
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}
