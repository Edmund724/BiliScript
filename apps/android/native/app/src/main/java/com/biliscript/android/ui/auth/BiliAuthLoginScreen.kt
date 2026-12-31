package com.biliscript.android.ui.auth

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.BILI_RISK_MESSAGE
import com.biliscript.android.R
import com.biliscript.android.RESULT_BILI_RISK
import com.biliscript.android.auth.BILI_CONFIRM_REQUEST
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.QrGenerateResult
import com.biliscript.android.auth.QrPollResult
import com.biliscript.android.auth.generateQrBitmap
import com.biliscript.android.auth.isSafeOfficialHttpsUrl
import com.biliscript.android.auth.launchBiliAppScanner
import com.biliscript.android.auth.saveQrBitmapToGallery
import com.biliscript.android.auth.showLoginReturnNotification
import com.biliscript.android.authLoginIntent
import com.biliscript.android.biliClientPackages
import com.biliscript.android.isTrustedBiliClient
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.mobile.core.QrPollStep
import com.biliscript.mobile.core.runQrLoginPolling
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.BiliLoginPage
import com.biliscript.mobile.me.ManualCookieDialog
import com.biliscript.mobile.me.QrLoginUiState
import com.biliscript.mobile.me.rememberAccountLogout
import com.biliscript.mobile.theme.BiliPrimaryButton
import com.biliscript.mobile.theme.BiliScriptSpacing
import com.biliscript.mobile.theme.BiliSecondaryButton
import com.biliscript.mobile.theme.biliFormFieldColors
import com.biliscript.mobile.theme.codeTextStyle
import com.biliscript.mobile.theme.inputRadius
import com.biliscript.mobile.theme.multilineInputRadius
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun BiliAuthLoginScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    authManager: BiliAuthManager = store.authManager
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val settings by store.settings.collectAsState()
    val accountState by store.accountState.collectAsState()
    val biliClientAvailable = remember(context) {
        biliClientPackages.any { isTrustedBiliClient(context, it) }
    }

    var qrState by remember { mutableStateOf<QrLoginUiState>(QrLoginUiState.Loading) }
    var actionNotice by remember { mutableStateOf<String?>(null) }
    var actionIsError by remember { mutableStateOf(false) }
    var savingQr by remember { mutableStateOf(false) }
    var webLoginBusy by remember { mutableStateOf(false) }
    var showManualDialog by rememberSaveable { mutableStateOf(false) }
    var manualCookie by remember { mutableStateOf("") }
    var manualRefreshToken by remember { mutableStateOf("") }
    var manualSubmitting by remember { mutableStateOf(false) }
    var manualError by remember { mutableStateOf<String?>(null) }
    val logout = rememberAccountLogout(accountState)
    var qrReloadToken by remember { mutableIntStateOf(0) }
    val resumePoll = remember { Channel<Unit>(Channel.CONFLATED) }
    var launchedSession by remember { mutableStateOf<QrGenerateResult?>(null) }

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    val webLoginLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_BILI_RISK) {
            authManager.requests.pause()
            actionNotice = BILI_RISK_MESSAGE
            actionIsError = true
            return@rememberLauncherForActivityResult
        }
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) return@rememberLauncherForActivityResult
        webLoginBusy = true
        actionNotice = null
        actionIsError = false
        scope.launch {
            val completed = authManager.completeWebViewLogin(data)
            webLoginBusy = false
            completed.onSuccess {
                onBack()
            }.onFailure { error ->
                actionNotice = error.message?.takeIf { it.isNotBlank() } ?: "官方网页登录凭据保存失败，请重试。"
                actionIsError = true
            }
        }
    }

    LaunchedEffect(accountState, qrReloadToken) {
        if (accountState is AuthAccountState.Authenticated) return@LaunchedEffect
        launchedSession = null
        qrState = QrLoginUiState.Loading
        actionNotice = null
        actionIsError = false
        val generated = authManager.generateQrCode()
        qrState = generated.fold(
            onSuccess = { session ->
                val bitmap = withContext(Dispatchers.Default) {
                    generateQrBitmap(session.url, sizePx = 512)
                }
                QrLoginUiState.Ready(session = session, bitmap = bitmap.asImageBitmap(), scanned = false)
            },
            onFailure = { error ->
                QrLoginUiState.Error(
                    error.message?.takeIf { it.isNotBlank() } ?: "无法生成登录二维码，请检查网络后重试。"
                )
            }
        )
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && qrState is QrLoginUiState.Ready) {
                resumePoll.trySend(Unit)
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val activeQrKey = (qrState as? QrLoginUiState.Ready)?.session?.qrcodeKey
    LaunchedEffect(activeQrKey, webLoginBusy, manualSubmitting) {
        val key = activeQrKey ?: return@LaunchedEffect
        if (webLoginBusy || manualSubmitting) return@LaunchedEffect
        // pollQrCode 先发布账号状态，轮询器在回调前还会检查是否需要继续。
        var approvedByThisPoll = false
        runQrLoginPolling(
            wakeSignal = resumePoll,
            shouldContinue = { approvedByThisPoll || accountState !is AuthAccountState.Authenticated },
            pollOnce = {
                when (val poll = authManager.pollQrCode(key)) {
                    QrPollResult.WaitingScan -> QrPollStep.Waiting
                    QrPollResult.ScannedAwaitingConfirm -> QrPollStep.Scanned
                    QrPollResult.Expired -> QrPollStep.Expired
                    is QrPollResult.RiskVerificationRequired ->
                        QrPollStep.RiskVerification(poll.verifyUrl, poll.message)
                    is QrPollResult.Authenticated -> {
                        approvedByThisPoll = true
                        QrPollStep.Approved(Unit)
                    }
                    is QrPollResult.Failed -> QrPollStep.TransientFailure(poll.message)
                }
            },
            onScanned = {
                val current = qrState
                if (current is QrLoginUiState.Ready && current.session.qrcodeKey == key) {
                    qrState = current.copy(scanned = true)
                }
            },
            onExpired = { qrState = QrLoginUiState.Expired },
            onRiskVerification = { verifyUrl, message ->
                qrState = QrLoginUiState.RiskVerification(verifyUrl, message)
            },
            onApproved = {
                if (launchedSession?.qrcodeKey == key &&
                    !lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
                ) {
                    context.findActivity()?.finishActivity(BILI_CONFIRM_REQUEST)
                    showLoginReturnNotification(context)
                }
                onBack()
            },
            onTransientFailure = { message ->
                actionNotice = message
                actionIsError = true
            }
        )
    }

    BiliAuthLoginContent(
        accountState = accountState,
        qrState = qrState,
        actionNotice = actionNotice,
        actionIsError = actionIsError,
        savingQr = savingQr,
        webLoginBusy = webLoginBusy,
        biliClientAvailable = biliClientAvailable,
        onBack = onBack,
        onRefreshQr = { qrReloadToken++ },
        onOneTapConfirm = { session ->
            actionNotice = null
            actionIsError = false
            val launched = context.findActivity()?.let { authManager.launchBiliAppConfirm(it, session) } == true
            if (!launched) {
                actionNotice = "无法拉起本机 B 站，请用另一设备扫码或选「官方网页登录」。"
                actionIsError = true
            } else {
                launchedSession = session
                actionNotice = "请在 B 站确认登录。如未自动返回，请切回 BiliScript。"
                actionIsError = false
            }
        },
        onSaveAndScan = { bitmap ->
            if (savingQr) return@BiliAuthLoginContent
            savingQr = true
            actionNotice = null
            actionIsError = false
            scope.launch {
                val saved = withContext(Dispatchers.IO) { saveQrBitmapToGallery(context, bitmap) }
                savingQr = false
                saved.onSuccess {
                    val launched = launchBiliAppScanner(context)
                    actionNotice = if (launched) {
                        "二维码已保存到相册「BiliScript」，请在 B 站扫一扫中选择该图片。"
                    } else {
                        "二维码已保存到相册「BiliScript」。当前环境未检测到 B 站客户端（鸿蒙卓易通等容器无法识别主系统应用），请用另一台设备扫码或选择下方「官方网页登录」。"
                    }
                    actionIsError = !launched
                }.onFailure { error ->
                    actionNotice = error.message?.takeIf { it.isNotBlank() } ?: "保存二维码失败，请重试。"
                    actionIsError = true
                }
            }
        },
        onOpenRiskVerify = { url ->
            if (isSafeOfficialHttpsUrl(url)) {
                runCatching {
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                }.onFailure {
                    actionNotice = "无法打开验证链接，请改用下方「官方网页登录」。"
                    actionIsError = true
                }
            } else {
                webLoginLauncher.launch(authLoginIntent(context, settings))
            }
        },
        onOpenOfficialWebLogin = {
            actionNotice = null
            actionIsError = false
            runCatching {
                webLoginLauncher.launch(authLoginIntent(context, settings))
            }.onFailure {
                actionNotice = "无法启动官方网页登录，请重试。"
                actionIsError = true
            }
        },
        onOpenManualCookie = {
            manualCookie = ""
            manualRefreshToken = ""
            manualError = null
            showManualDialog = true
        },
        onRequestLogout = logout::request
    )

    if (showManualDialog) {
        ManualCookieLoginDialog(
            cookieInput = manualCookie,
            onCookieInputChange = {
                manualCookie = it
                if (manualError != null) manualError = null
            },
            refreshTokenInput = manualRefreshToken,
            onRefreshTokenChange = { manualRefreshToken = it },
            submitting = manualSubmitting,
            errorMessage = manualError,
            onSubmit = {
                if (manualSubmitting) return@ManualCookieLoginDialog
                manualSubmitting = true
                manualError = null
                scope.launch {
                    val result = authManager.loginWithManualCookie(
                        rawCookie = manualCookie,
                        rawRefreshToken = manualRefreshToken.ifBlank { null }
                    )
                    manualSubmitting = false
                    result.onSuccess {
                        showManualDialog = false
                        manualCookie = ""
                        manualRefreshToken = ""
                        onBack()
                    }.onFailure { error ->
                        manualError = error.message?.takeIf { it.isNotBlank() } ?: "Cookie 校验失败，请检查格式后重试。"
                    }
                }
            },
            onDismiss = {
                if (!manualSubmitting) {
                    showManualDialog = false
                    manualCookie = ""
                    manualRefreshToken = ""
                    manualError = null
                }
            }
        )
    }

    LogoutConfirmation(authManager, logout)
}

@Composable
internal fun BiliAuthLoginContent(
    accountState: AuthAccountState,
    qrState: QrLoginUiState,
    actionNotice: String?,
    actionIsError: Boolean,
    savingQr: Boolean,
    webLoginBusy: Boolean,
    biliClientAvailable: Boolean = true,
    onBack: () -> Unit,
    onRefreshQr: () -> Unit,
    onOneTapConfirm: (QrGenerateResult) -> Unit,
    onSaveAndScan: (bitmap: Bitmap) -> Unit,
    onOpenRiskVerify: (verifyUrl: String?) -> Unit,
    onOpenOfficialWebLogin: () -> Unit,
    onOpenManualCookie: () -> Unit,
    onRequestLogout: () -> Unit
) {
    BiliLoginPage(
        accountState = accountState,
        avatar = (accountState as? AuthAccountState.Authenticated)?.let { rememberBiliCoverBitmap(it.faceUrl.orEmpty()) },
        qrState = qrState,
        actionNotice = actionNotice,
        actionIsError = actionIsError,
        webLoginBusy = webLoginBusy,
        onBack = onBack,
        onRefreshQr = onRefreshQr,
        onOpenRiskVerify = onOpenRiskVerify,
        onOpenOfficialWebLogin = onOpenOfficialWebLogin,
        onOpenManualCookie = onOpenManualCookie,
        onRequestLogout = onRequestLogout,
        webSubtitle = "在隔离进程打开 B 站官方登录页，凭据直存系统密钥库并清除临时缓存",
        manualSubtitle = "粘贴 SESSDATA、bili_jct、DedeUserID 及可选 ac_time_value",
        qrHint = if (biliClientAvailable) null else "当前环境无法访问本机 B 站客户端（如鸿蒙卓易通等容器）。请用另一台设备的 B 站扫描上方二维码，或选择下方「官方网页登录」。",
        riskHost = (qrState as? QrLoginUiState.RiskVerification)?.verifyUrl?.let { Uri.parse(it).host },
        clientActions = { ready ->
            Spacer(modifier = Modifier.height(BiliScriptSpacing.group))

            BiliPrimaryButton(
                text = "一键唤起 B 站客户端确认登录",
                onClick = { onOneTapConfirm(ready.session) },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("auth_one_tap_bili_button")
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
            BiliSecondaryButton(
                text = "保存二维码并打开 B 站扫一扫",
                onClick = { onSaveAndScan(ready.bitmap.asAndroidBitmap()) },
                busy = savingQr,
                leadingIcon = {
                    Icon(
                        painter = painterResource(R.drawable.ms_qr_code_scanner),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("auth_save_and_scan_button")
            )
        }
    )
}

@Composable
internal fun ManualCookieLoginDialog(
    cookieInput: String,
    onCookieInputChange: (String) -> Unit,
    refreshTokenInput: String,
    onRefreshTokenChange: (String) -> Unit,
    submitting: Boolean,
    errorMessage: String?,
    onSubmit: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = BiliScriptTheme.colors
    ManualCookieDialog(
        instructions = "需包含 SESSDATA、bili_jct、DedeUserID，凭据仅保存于本机 Android Keystore。可从已登录 B 站的浏览器复制完整 Cookie 粘贴到下方。",
        canSubmit = cookieInput.isNotBlank(),
        submitting = submitting,
        errorMessage = errorMessage,
        onSubmit = onSubmit,
        onDismiss = onDismiss
    ) {
        OutlinedTextField(
            value = cookieInput,
            onValueChange = onCookieInputChange,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("auth_manual_cookie_input"),
            enabled = !submitting,
            minLines = 3,
            maxLines = 5,
            textStyle = codeTextStyle(MaterialTheme.typography.bodySmall).copy(color = colors.textPrimary),
            placeholder = {
                Text(
                    text = "SESSDATA=...; bili_jct=...; DedeUserID=...",
                    style = codeTextStyle(MaterialTheme.typography.bodySmall),
                    color = colors.textFaint
                )
            },
            shape = RoundedCornerShape(colors.multilineInputRadius),
            colors = biliFormFieldColors()
        )
        OutlinedTextField(
            value = refreshTokenInput,
            onValueChange = onRefreshTokenChange,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("auth_manual_refresh_token_input"),
            enabled = !submitting,
            singleLine = true,
            textStyle = codeTextStyle(MaterialTheme.typography.bodySmall).copy(color = colors.textPrimary),
            placeholder = {
                Text(
                    text = "ac_time_value（可选，用于自动续期）",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textFaint
                )
            },
            shape = RoundedCornerShape(colors.inputRadius),
            colors = biliFormFieldColors()
        )
    }
}
