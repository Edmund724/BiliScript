import BiliScriptKit
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private var started = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started, let context = extensionContext else { return }
        started = true
        Task {
            let items = context.inputItems.compactMap { $0 as? NSExtensionItem }
            for item in items {
                for provider in item.attachments ?? [] {
                    for type in [UTType.url, .plainText] where provider.hasItemConformingToTypeIdentifier(type.identifier) {
                        let value = try? await provider.loadItem(forTypeIdentifier: type.identifier, options: nil)
                        let text = (value as? URL)?.absoluteString ?? (value as? String)
                            ?? (value as? Data).flatMap { String(data: $0, encoding: .utf8) }
                        if let text, let link = VideoLink.extract(in: text) {
                            showReader(link)
                            return
                        }
                    }
                }
                if let text = item.attributedContentText?.string, let link = VideoLink.extract(in: text) {
                    showReader(link)
                    return
                }
            }
            finish("未找到 B 站视频或图文链接", message: "请从视频、动态或专栏详情页分享，或复制链接到 BiliScript。")
        }
    }

    private func showReader(_ link: String) {
        let entry = AppleBridge { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
        let host = IosReaderKt.readerViewController(entry: entry, archive: nil, sharedLink: link)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    private func finish(_ title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "完成", style: .default) { _ in
            self.extensionContext?.completeRequest(returningItems: nil)
        })
        present(alert, animated: true)
    }
}
