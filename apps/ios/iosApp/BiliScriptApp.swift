import SwiftUI

@main
struct BiliScriptApp: App {
    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if CommandLine.arguments.contains("-OfflineSample") {
                ReaderController(session: nil, model: nil)
            } else {
                VideoHome()
            }
            #else
            VideoHome()
            #endif
        }
    }
}
