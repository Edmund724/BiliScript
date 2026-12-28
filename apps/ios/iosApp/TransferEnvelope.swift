import CommonCrypto
import CryptoKit
import Foundation
import Security

// 与桌面扩展的 BS2 接收协议保持一致。接收码、派生密钥和明文都不持久化。
final class TransferEnvelope {
    private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    private static let prefix = "BS2:"
    private static let aad = Data("BiliScript:credentials:v2:qr".utf8)
    private static let salt = Array("BiliScript:credentials:v2:kdf".utf8)
    private static let label = Data("BiliScript:credentials:v2:fingerprint".utf8)

    private(set) var code: String
    let fingerprint: String
    let expiresAtMillis: Int64
    private let deadline: ContinuousClock.Instant
    private let now: () -> Date
    private let elapsed: () -> ContinuousClock.Instant
    private var key: SymmetricKey?

    static func generate() -> TransferEnvelope? {
        var bytes = [UInt8](repeating: 0, count: 12)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        return TransferEnvelope(code: String(bytes.map { alphabet[Int($0 & 31)] }))
    }

    init?(code: String, now: @escaping () -> Date = Date.init,
          elapsed: @escaping () -> ContinuousClock.Instant = { .now }) {
        guard code.count == 12, code.allSatisfy(Self.alphabet.contains) else { return nil }
        self.now = now
        self.elapsed = elapsed
        self.code = code
        deadline = elapsed().advanced(by: .seconds(600))
        expiresAtMillis = Int64(now().timeIntervalSince1970 + 600) * 1_000

        var material = [UInt8](repeating: 0, count: 16)
        defer { _ = material.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        let status = code.withCString { password in
            CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), password, code.utf8.count,
                                Self.salt, Self.salt.count, CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                                600_000, &material, 16)
        }
        guard status == Int32(kCCSuccess) else { return nil }
        var hash = CryptoKit.SHA256()
        hash.update(data: Self.label)
        hash.update(data: material)
        let digest = Array(hash.finalize().prefix(6))
        fingerprint = [0, 2, 4].map {
            String(format: "%02X%02X", digest[$0], digest[$0 + 1])
        }.joined(separator: "-")
        key = SymmetricKey(data: material)
    }

    var active: Bool {
        if elapsed() >= deadline || now().timeIntervalSince1970 >= Double(expiresAtMillis) / 1_000 { close() }
        return !code.isEmpty
    }

    func close() {
        key = nil
        code = ""
    }

    func open(_ qr: String) -> String? {
        guard active, let key, qr.utf8.count <= 2_331, qr.hasPrefix(Self.prefix) else { return nil }
        let encoded = qr.dropFirst(Self.prefix.count)
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padded = encoded + String(repeating: "=", count: (4 - encoded.utf8.count % 4) % 4)
        guard let data = Data(base64Encoded: padded), data.count >= 28 else { return nil }
        let canonical = data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        guard qr == Self.prefix + canonical,
              let box = try? AES.GCM.SealedBox(combined: data),
              var bytes = try? AES.GCM.open(box, using: key, authenticating: Self.aad) else { return nil }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        guard active, let result = String(data: bytes, encoding: .utf8) else { return nil }
        self.key = nil
        return result
    }
}
