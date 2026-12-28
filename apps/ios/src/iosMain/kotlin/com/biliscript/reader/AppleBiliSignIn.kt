package com.biliscript.reader

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.ui.uikit.LocalUIViewController
import com.biliscript.mobile.me.*
import com.biliscript.mobile.settings.SettingsSecretField
import kotlinx.coroutines.*
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UISceneDidActivateNotification
import platform.UIKit.UISceneWillDeactivateNotification

@Composable
private fun loginActive(): Boolean {
    val controller = LocalUIViewController.current
    var active by remember { mutableStateOf(true) }
    DisposableEffect(controller) {
        val center = NSNotificationCenter.defaultCenter
        fun observe(name: String, value: Boolean) =
            center.addObserverForName(name, null, NSOperationQueue.mainQueue) {
                if (it?.`object` == controller.view.window?.windowScene) active = value
            }
        val pane = observe(checkNotNull(UISceneDidActivateNotification), true)
        val pause = observe(checkNotNull(UISceneWillDeactivateNotification), false)
        onDispose {
            center.removeObserver(pane)
            center.removeObserver(pause)
        }
    }
    return active
}

@Composable
private fun ManualLogin(account: AppleBiliAccount, onBack: () -> Unit, onDone: () -> Unit) {
    val text = remember { TextFieldState() }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    DisposableEffect(text) { onDispose { text.edit { replace(0, length, "") } } }
    ManualCookieDialog(
        instructions = "请粘贴自己账号的 Cookie，需包含 SESSDATA、bili_jct、DedeUserID。仅将读取所需的凭据保存在本机钥匙串。",
        canSubmit = text.text.isNotBlank(),
        submitting = busy,
        errorMessage = error,
        onSubmit = {
            val credentials = manualCredentials(text.text.toString())
            if (credentials == null) {
                error = "登录字段缺失或格式有误，请重新复制完整的 Cookie。"
            } else {
                busy = true
                error = null
                scope.launch {
                    try {
                        error = account.login(credentials)
                        if (error == null) onDone()
                    } finally {
                        busy = false
                    }
                }
            }
        },
        onDismiss = { if (!busy) onBack() }
    ) {
        SettingsSecretField(
            label = "Cookie",
            state = text,
            enabled = !busy,
            fieldTestTag = "auth_manual_cookie_input"
        )
    }
}

@Composable
internal fun AppleBiliLogin(account: AppleBiliAccount, onBack: () -> Unit) {
    var web by remember { mutableStateOf(false) }
    var manual by remember { mutableStateOf(false) }
    var confirmLogout by remember { mutableStateOf(false) }
    val back = {
        if (web && account.state !is AuthAccountState.Authenticated) web = false else onBack()
    }
    AppleBack(!manual && !confirmLogout, back)
    if (web) {
        AppleBiliWebLogin(account, back)
        return
    }
    val active = loginActive()
    var revision by remember { mutableIntStateOf(0) }
    var qr by remember(revision) { mutableStateOf<QrLoginUiState>(QrLoginUiState.Loading) }
    LaunchedEffect(revision, active, manual) {
        if (!active || manual || account.state != AuthAccountState.Anonymous) return@LaunchedEffect
        try {
            val ready = when (val status = qr) {
                QrLoginUiState.Loading -> {
                    val code = requestLoginQr()
                    val bitmap = withContext(Dispatchers.Default) { loginQrBitmap(code) }
                    QrLoginUiState.Ready(code, bitmap).also { qr = it }
                }
                is QrLoginUiState.Ready -> status
                else -> return@LaunchedEffect
            }
            while (isActive) {
                delay(2500)
                when (val result = pollLoginQr(ready.session)) {
                    BiliScanResult.Waiting -> Unit
                    BiliScanResult.Scanned -> qr = ready.copy(scanned = true)
                    BiliScanResult.Expired -> {
                        qr = QrLoginUiState.Expired
                        break
                    }
                    BiliScanResult.Verification -> {
                        qr = QrLoginUiState.RiskVerification(null, "请通过 B 站官方网页登录完成安全验证。")
                        break
                    }
                    is BiliScanResult.Approved -> {
                        val issue = account.login(result.credentials)
                        if (issue == null) onBack() else qr = QrLoginUiState.Error(issue)
                        break
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            qr = QrLoginUiState.Error("无法确认二维码状态，请检查网络，或使用官方网页登录。")
        }
    }
    BiliLoginPage(
        accountState = account.state,
        qrState = if (active) qr else QrLoginUiState.Loading,
        onBack = onBack,
        onRefreshQr = { revision++ },
        onOpenRiskVerify = { web = true },
        onOpenOfficialWebLogin = { web = true },
        onOpenManualCookie = { manual = true },
        onRequestLogout = { confirmLogout = true },
        webSubtitle = "在独立的 B 站官方登录页完成验证，关闭后清除临时网页数据",
        manualSubtitle = "粘贴 SESSDATA、bili_jct 和 DedeUserID",
        qrHint = "请用另一台设备的 B 站客户端扫码。确认登录后，只读凭据将保存在本机钥匙串。"
    )
    if (manual) ManualLogin(account, onBack = { manual = false }, onDone = onBack)
    if (confirmLogout) AccountLogoutDialog(
        onConfirm = { account.logout(); onBack() },
        onDismiss = { confirmLogout = false }
    )
}
