import AVFoundation
import BiliScriptKit
import UIKit

final class DeviceCredentialReceiver: NSObject, CredentialReceiver {
    private let envelope: TransferEnvelope
    private var capture: CredentialCapture?

    static func generate() -> DeviceCredentialReceiver? {
        guard Bundle.main.bundleURL.pathExtension != "appex", let generated = TransferEnvelope.generate() else { return nil }
        return DeviceCredentialReceiver(generated)
    }

    private init(_ envelope: TransferEnvelope) {
        self.envelope = envelope
        super.init()
    }

    var registrationCode: String { envelope.code }
    var fingerprint: String { envelope.fingerprint }
    var expiresAtMillis: Int64 { envelope.expiresAtMillis }
    var active: Bool { envelope.active }

    func putCodeOnPasteboard() -> Bool {
        guard active else { return false }
        MainActor.assumeIsolated {
            UIPasteboard.general.setItems([["public.utf8-plain-text": registrationCode]],
                options: [.localOnly: true, .expirationDate: Date(timeIntervalSince1970: Double(expiresAtMillis) / 1_000)])
        }
        return true
    }

    func openQr(value: String) -> String? { envelope.open(value) }

    func camera(listener: CredentialCameraListener) -> UIView {
        MainActor.assumeIsolated {
            capture?.stop()
            let next = CredentialCapture(listener)
            capture = next
            return next.open()
        }
    }

    func releaseCamera(view: UIView) {
        guard capture?.view === view else { return }
        capture?.stop()
        capture = nil
    }

    func closeReceiver() {
        envelope.close()
        capture?.stop()
        capture = nil
    }
}

private final class CameraPreview: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    private var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    private var rotation: AVCaptureDevice.RotationCoordinator?
    private var observation: NSKeyValueObservation?

    func attach(_ session: AVCaptureSession, device: AVCaptureDevice) {
        preview.session = session
        preview.videoGravity = .resizeAspectFill
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: preview)
        rotation = coordinator
        observation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) {
            [weak self] coordinator, _ in
            let angle = coordinator.videoRotationAngleForHorizonLevelPreview
            DispatchQueue.main.async {
                guard let connection = self?.preview.connection, connection.isVideoRotationAngleSupported(angle) else { return }
                connection.videoRotationAngle = angle
            }
        }
    }

    func detach() {
        observation = nil
        rotation = nil
        preview.session = nil
    }
}

// 权限、视图与结果回调都在主线程。相机图的配置、启动和关闭依次在独立队列执行。
private final class CredentialCapture: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    private let queue = DispatchQueue(label: "com.biliscript.credential-camera")
    private let session = AVCaptureSession()
    private let output = AVCaptureMetadataOutput()
    private var listener: CredentialCameraListener?
    private var observer: NSObjectProtocol?
    private(set) weak var view: CameraPreview?

    init(_ listener: CredentialCameraListener) {
        self.listener = listener
    }

    @MainActor func open() -> UIView {
        let preview = CameraPreview()
        view = preview
        observer = NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification,
            object: session, queue: .main) { [weak self] _ in self?.reject() }
        AVCaptureDevice.requestAccess(for: .video) { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self, self.listener != nil else { return }
                guard allowed else {
                    self.reject("未获相机权限，请在系统设置中允许相机访问后重新扫码。")
                    return
                }
                self.queue.async { [weak self] in self?.configure() }
            }
        }
        return preview
    }

    private func configure() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else {
            DispatchQueue.main.async { [weak self] in self?.reject() }
            return
        }
        session.addInput(input)
        guard session.canAddOutput(output) else {
            DispatchQueue.main.async { [weak self] in self?.reject() }
            return
        }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else {
            DispatchQueue.main.async { [weak self] in self?.reject() }
            return
        }
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        DispatchQueue.main.async { [weak self] in
            guard let self, self.listener != nil, let view = self.view else { return }
            view.attach(self.session, device: device)
            self.queue.async { [weak self] in self?.session.startRunning() }
        }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        guard let current = listener,
              let row = objects.first as? AVMetadataMachineReadableCodeObject, row.type == .qr,
              let value = row.stringValue else { return }
        guard value.hasPrefix("BS2:"), value.utf8.count <= 2_331 else {
            reject("请扫描 BiliScript 电脑扩展生成的凭据迁移二维码。")
            return
        }
        stop()
        current.received(value: value)
    }

    private func reject(_ message: String = "无法打开相机，请检查设备后重试。") {
        let current = listener
        stop()
        current?.rejected(message: message)
    }

    func stop() {
        guard listener != nil else { return }
        listener = nil
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        queue.async { [session, output, weak view] in
            output.setMetadataObjectsDelegate(nil, queue: nil)
            if session.isRunning { session.stopRunning() }
            DispatchQueue.main.async { view?.detach() }
        }
    }
}
