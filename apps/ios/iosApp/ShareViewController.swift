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
                        if let text, let link = InboxEntry.videoLink(in: text) {
                            save(link)
                            return
                        }
                    }
                }
                if let text = item.attributedContentText?.string, let link = InboxEntry.videoLink(in: text) {
                    save(link)
                    return
                }
            }
            finish("未找到 B 站视频链接", message: "请从视频详情页分享，或复制链接到 BiliScript。")
        }
    }

    private func save(_ link: String) {
        do {
            _ = try Inbox().save(link)
            finish("已存入 BiliScript 收件箱", message: "打开 BiliScript 即可读取字幕。")
        } catch {
            finish("保存失败", message: "请复制链接，在 BiliScript 中粘贴后重试。")
        }
    }

    private func finish(_ title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "完成", style: .default) { _ in
            self.extensionContext?.completeRequest(returningItems: nil)
        })
        present(alert, animated: true)
    }
}
