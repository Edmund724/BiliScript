import SwiftUI

@main
struct BiliScriptApp: App {
    @StateObject private var library = Library()

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if CommandLine.arguments.contains("-OfflineSample") {
                ReaderController(session: nil, model: nil)
            } else {
                VideoHome(library: library)
            }
            #else
            VideoHome(library: library)
            #endif
        }
    }
}
