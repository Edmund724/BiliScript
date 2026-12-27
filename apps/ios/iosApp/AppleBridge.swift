import BiliScriptKit
import Foundation

final class AppleBridge: NSObject, VideoEntry {
    private let finish: () -> Void

    init(finish: @escaping () -> Void = {}) {
        self.finish = finish
        super.init()
    }

    func normalizeLink(text: String) -> String? { VideoLink.extract(in: text) }

    func finishShare() { finish() }
}
