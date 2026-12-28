import Foundation

// 与 Android TransferSessionTest 使用相同的扩展互操作向量。
@main
struct TransferEnvelopeSmoke {
    static func main() {
        let code = "ABCDEFGHJKLM"
        let qr = "BS2:rxPDQPP_0xvbyK6P3p97xppWnsG_W_iIC3TOfZigyvb-NIks5srDWJZy8HA4kneYsQ"
        let receiver = TransferEnvelope(code: code)!
        precondition(receiver.fingerprint == "A658-E242-267F")
        precondition(receiver.open(qr + "=") == nil)
        precondition(receiver.open(qr.replacingOccurrences(of: "rxPD", with: "ryPD")) == nil)
        precondition(receiver.open(qr) == #"{"provider":"测试"}"#)
        precondition(receiver.active && receiver.open(qr) == nil)
        receiver.close()
        precondition(!receiver.active && receiver.code.isEmpty)

        var wall = Date()
        let expired = TransferEnvelope(code: code, now: { wall })!
        wall.addTimeInterval(601)
        precondition(!expired.active && expired.open(qr) == nil)
        var clock = ContinuousClock.Instant.now
        let suspended = TransferEnvelope(code: code, elapsed: { clock })!
        clock = clock.advanced(by: .seconds(600))
        precondition(!suspended.active && suspended.open(qr) == nil)

        let random = TransferEnvelope.generate()!
        precondition(random.active && random.code.utf8.count == 12)
        random.close()
        print("BS2 互操作、完整性、单次接收和过期检查通过")
    }
}
