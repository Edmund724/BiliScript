package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.UIKitView
import com.biliscript.mobile.settings.TransferCameraPanel
import com.biliscript.mobile.settings.TransferContent
import com.biliscript.mobile.settings.TransferStep
import com.biliscript.mobile.theme.BiliScriptTheme
import kotlinx.coroutines.*
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UIApplicationDidEnterBackgroundNotification
import platform.UIKit.UIView

// 只由主应用实现，分享扩展不接入相机和配置导入。
interface ConfigurationEntry {
    fun configurationVault(): ConfigurationVault
    fun credentialReceiver(): CredentialReceiver?
}

interface CredentialReceiver {
    val registrationCode: String
    val fingerprint: String
    val expiresAtMillis: Long
    val active: Boolean
    fun putCodeOnPasteboard(): Boolean
    fun openQr(value: String): String?
    fun camera(listener: CredentialCameraListener): UIView
    fun releaseCamera(view: UIView)
    fun closeReceiver()
}

interface CredentialCameraListener {
    fun received(value: String)
    fun rejected(message: String)
}

private const val EXPIRED = "接收码已过期，请重新接收并在电脑上生成新二维码。"
private const val INVALID = "二维码无效或与本机不匹配，请重新接收并核对指纹。"

private class TransferState(private val entry: ConfigurationEntry, private val scope: CoroutineScope) {
    var step by mutableStateOf<TransferStep>(TransferStep.Idle())
        private set
    var copyMessage by mutableStateOf("")
        private set
    private var operation: Job? = null
    private var channel: CredentialReceiver? = null

    fun cancel(message: String = "") {
        operation?.cancel()
        operation = null
        channel?.closeReceiver()
        channel = null
        step = TransferStep.Idle(message)
        copyMessage = ""
    }

    fun copy(code: String) {
        val session = channel ?: return
        if (!session.active) return cancel(EXPIRED)
        if (code != session.registrationCode) return
        copyMessage = if (session.putCodeOnPasteboard()) "已复制接收码" else "复制失败，请在电脑上手动输入接收码。"
    }

    fun start(onApplied: () -> Unit) {
        if (step !is TransferStep.Idle) return
        copyMessage = ""
        step = TransferStep.Busy("正在生成接收码")
        operation = scope.launch {
            var generated: CredentialReceiver? = null
            var expiry: Job? = null
            var failure = "无法生成接收码，请重新接收。"
            try {
                withContext(Dispatchers.Default) { generated = entry.credentialReceiver() }
                val session = checkNotNull(generated)
                channel = session
                expiry = launch {
                    while (session.active) delay(1_000)
                    this@TransferState.cancel(EXPIRED)
                }
                val code = TransferStep.Code(session.registrationCode, session.fingerprint, CompletableDeferred())
                step = code
                val qr = code.scanned.await()
                code.stage = TransferStep.Code.Stage.RECOGNIZED
                delay(1_000)
                step = TransferStep.Busy("正在读取凭据")
                failure = INVALID
                val content = checkNotNull(session.openQr(qr))
                val vault = entry.configurationVault()
                failure = "无法读取钥匙串，请解锁设备后重新接收。"
                val saved = checkNotNull(vault.readConfiguration())
                failure = INVALID
                val update = appleConfiguration {
                    val preview = previewCredentials(saved, content, session.expiresAtMillis)
                    try {
                        failure = "未找到本机支持的 AI、转写或搜索平台，请在电脑上重新选择。"
                        require(preview.entries.isNotEmpty())
                        val review = TransferStep.Review(preview.entries)
                        step = review
                        val confirmed = review.awaitConfirmation()
                        failure = "无法保存凭据，请检查本机平台配置后重新接收。"
                        step = TransferStep.Busy("正在保存凭据")
                        check(session.active)
                        confirmCredentials(saved, preview, confirmed)
                    } finally {
                        withContext(NonCancellable) { cancelCredentials(preview) }
                    }
                }
                ensureActive()
                check(session.active)
                val error = vault.saveConfiguration(update)
                val count = update.chat.size + update.transcription.size + update.search.size
                step = TransferStep.Idle(error ?: if (update.search.isEmpty()) "已保存 $count 项凭据。"
                    else "已保存 $count 项凭据。请在搜索设置中核对并启用新平台。")
                if (error == null) onApplied()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                ensureActive()
                step = TransferStep.Idle(if (channel?.active == false) EXPIRED else failure)
            } finally {
                expiry?.cancel()
                generated?.closeReceiver()
                if (channel === generated) channel = null
            }
        }
    }

    @Composable
    fun Scanner(code: TransferStep.Code) {
        val session = channel ?: return
        TransferCameraPanel(code.stage == TransferStep.Code.Stage.RECOGNIZED, { cancel() },
            Modifier.fillMaxWidth().heightIn(max = 460.dp)) {
            UIKitView(
                factory = {
                    session.camera(object : CredentialCameraListener {
                        override fun received(value: String) {
                            if (step === code) code.scanned.complete(value)
                        }
                        override fun rejected(message: String) {
                            if (step === code) cancel(message)
                        }
                    })
                },
                modifier = Modifier.fillMaxSize(),
                onRelease = session::releaseCamera
            )
        }
    }
}

@Composable
internal fun AppleTransfer(entry: ConfigurationEntry, onApplied: () -> Unit) {
    val scope = rememberCoroutineScope()
    val state = remember(entry, scope) { TransferState(entry, scope) }
    val applied by rememberUpdatedState(onApplied)
    DisposableEffect(state) {
        val center = NSNotificationCenter.defaultCenter
        val observer = center.addObserverForName(
            UIApplicationDidEnterBackgroundNotification, null, NSOperationQueue.mainQueue
        ) {
            if (state.step !is TransferStep.Idle) state.cancel("已结束接收，请重新生成接收码。")
        }
        onDispose {
            center.removeObserver(observer)
            state.cancel()
        }
    }
    TransferContent(state.step, { state.start { applied() } }, { state.cancel() }, state::copy) { state.Scanner(it) }
    if ((state.step as? TransferStep.Code)?.stage == TransferStep.Code.Stage.CODE && state.copyMessage.isNotEmpty()) {
        Text(state.copyMessage, color = BiliScriptTheme.colors.textSecondary, style = MaterialTheme.typography.bodySmall)
    }
}
