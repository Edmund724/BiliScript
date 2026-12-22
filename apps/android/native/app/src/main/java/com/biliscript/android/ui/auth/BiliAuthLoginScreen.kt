package com.biliscript.android.ui.auth

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.auth.BILI_CONFIRM_REQUEST
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.QrGenerateResult
import com.biliscript.android.auth.QrPollResult
import com.biliscript.android.auth.generateQrBitmap
import com.biliscript.android.auth.isSafeOfficialHttpsUrl
import com.biliscript.android.auth.launchBiliAppScanner
import com.biliscript.android.auth.saveQrBitmapToGallery
import com.biliscript.android.auth.showLoginReturnNotification
import com.biliscript.android.BILI_RISK_MESSAGE
import com.biliscript.android.authLoginIntent
import com.biliscript.android.biliClientPackages
import com.biliscript.android.isTrustedBiliClient
import com.biliscript.android.RESULT_BILI_RISK
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.navigation.findActivity
import com.biliscript.android.ui.theme.biliVerticalScroll
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSubpageScaffold
import com.biliscript.android.ui.theme.biliFormFieldColors
import com.biliscript.android.ui.theme.inputRadius
import com.biliscript.android.ui.theme.multilineInputRadius
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal sealed interface QrLoginUiState {
    data object Loading : QrLoginUiState
    data class Ready(
        val session: QrGenerateResult,
        val bitmap: Bitmap,
        val scanned: Boolean = false
    ) : QrLoginUiState
    data object Expired : QrLoginUiState
    data class RiskVerification(
        val verifyUrl: String?,
        val message: String
    ) : QrLoginUiState
    data class Error(val message: String) : QrLoginUiState
}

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
    var showLogoutConfirm by remember { mutableStateOf(false) }
    var qrReloadToken by remember { mutableIntStateOf(0) }
    val resumePoll = remember { Channel<Unit>(Channel.CONFLATED) }
    var launchedSession by remember { mutableStateOf<QrGenerateResult?>(null) }

    LaunchedEffect(authManager) {
        authManager.initialize()
    }

    val clearWebLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) {}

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
                QrLoginUiState.Ready(session = session, bitmap = bitmap, scanned = false)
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

    suspend fun pollOnce(qrcodeKey: String): Boolean {
        return when (val poll = authManager.pollQrCode(qrcodeKey)) {
            QrPollResult.WaitingScan -> true
            QrPollResult.ScannedAwaitingConfirm -> {
                val current = qrState
                if (current is QrLoginUiState.Ready && current.session.qrcodeKey == qrcodeKey) {
                    qrState = current.copy(scanned = true)
                }
                true
            }
            QrPollResult.Expired -> {
                qrState = QrLoginUiState.Expired
                false
            }
            is QrPollResult.RiskVerificationRequired -> {
                qrState = QrLoginUiState.RiskVerification(poll.verifyUrl, poll.message)
                false
            }
            is QrPollResult.Authenticated -> {
                if (launchedSession?.qrcodeKey == qrcodeKey &&
                    !lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
                ) {
                    context.findActivity()?.finishActivity(BILI_CONFIRM_REQUEST)
                    showLoginReturnNotification(context)
                }
                onBack()
                false
            }
            is QrPollResult.Failed -> {
                actionNotice = poll.message
                actionIsError = true
                true
            }
        }
    }

    val activeQrKey = (qrState as? QrLoginUiState.Ready)?.session?.qrcodeKey
    LaunchedEffect(activeQrKey, webLoginBusy, manualSubmitting) {
        val key = activeQrKey ?: return@LaunchedEffect
        if (webLoginBusy || manualSubmitting) return@LaunchedEffect
        while (isActive) {
            withTimeoutOrNull(2500L) { resumePoll.receive() }
            if (accountState is AuthAccountState.Authenticated || !pollOnce(key)) break
        }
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
                actionNotice = "无法打开本机 B 站客户端（鸿蒙卓易通等容器无法识别主系统应用），请用另一台设备扫码或选择下方「官方网页登录」。"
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
        onRequestLogout = { showLogoutConfirm = true }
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

    if (showLogoutConfirm) {
        BiliConfirmDialog(
            title = "退出 B 站账号？",
            message = "将清除本机加密存储中的 B 站登录凭据及隔离网页缓存，不影响伴读记录与设置。",
            confirmLabel = "退出登录",
            onConfirm = {
                showLogoutConfirm = false
                authManager.logout {
                    runCatching { clearWebLauncher.launch(clearAuthWebDataIntent(context)) }
                }
            },
            onDismiss = { showLogoutConfirm = false },
            destructive = true
        )
    }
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
    val colors = BiliScriptTheme.colors
    val scrollState = rememberScrollState()
    val isScrolled by remember(scrollState) {
        derivedStateOf { scrollState.value > 0 }
    }

    BiliSubpageScaffold(
        title = "登录 B 站账号",
        isScrolled = isScrolled,
        modifier = Modifier.testTag("auth_login_screen"),
        onBack = onBack,
        backButtonTestTag = "auth_back_button"
    ) { topOverlayPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .biliVerticalScroll(scrollState)
                .navigationBarsPadding()
                .padding(
                    start = BiliScriptTheme.pageGutter,
                    end = BiliScriptTheme.pageGutter,
                    top = topOverlayPadding + BiliScriptSpacing.group,
                    bottom = BiliScriptSpacing.group
                ),
            verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.group)
        ) {
                if (accountState is AuthAccountState.Authenticated) {
                    BiliSurfaceCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("auth_already_logged_in_card")
                    ) {
                        AccountIdentity(accountState)
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.group))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                        ) {
                            BiliPrimaryButton(
                                text = "返回",
                                onClick = onBack,
                                modifier = Modifier.weight(1f)
                            )
                            BiliDangerButton(
                                text = "退出登录",
                                onClick = onRequestLogout,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("auth_screen_logout_button")
                            )
                        }
                    }
                } else {
                    BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                        BiliSectionHeader(
                            title = "客户端确认与扫码登录",
                            trailing = {
                                BiliTouchIconButton(
                                    onClick = onRefreshQr,
                                    contentDescription = "刷新二维码",
                                    tint = colors.textSecondary,
                                    modifier = Modifier.testTag("auth_refresh_qr_icon")
                                ) {
                                    Icon(
                                        imageVector = Icons.Outlined.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.item))

                        when (qrState) {
                            QrLoginUiState.Loading -> {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(212.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Column(
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                    ) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(24.dp),
                                            strokeWidth = 2.dp,
                                            color = colors.accent
                                        )
                                        BiliStatusDot(label = "正在生成二维码", tone = BiliStatusTone.ACCENT)
                                    }
                                }
                            }

                            is QrLoginUiState.Ready -> {
                                Column(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalAlignment = Alignment.CenterHorizontally
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(204.dp)
                                            .clip(RoundedCornerShape(BiliScriptRadius.md))
                                            .background(Color.White)
                                            .padding(BiliScriptSpacing.related)
                                            .testTag("auth_qr_image_box"),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Image(
                                            bitmap = qrState.bitmap.asImageBitmap(),
                                            contentDescription = "B 站登录二维码",
                                            modifier = Modifier.fillMaxSize()
                                        )
                                    }
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                                    if (qrState.scanned) {
                                        BiliStatusDot(
                                            label = "已扫码，请在 B 站客户端点确认",
                                            tone = BiliStatusTone.SUCCESS
                                        )
                                    } else {
                                        BiliStatusDot(
                                            label = "等待客户端确认或扫码",
                                            tone = BiliStatusTone.ACCENT
                                        )
                                    }
                                    if (!biliClientAvailable) {
                                        Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                        Text(
                                            text = "当前环境无法访问本机 B 站客户端（如鸿蒙卓易通容器）。请用另一台设备的 B 站扫描上方二维码，或选择下方「官方网页登录」。",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.textSecondary,
                                            modifier = Modifier.testTag("auth_bili_client_unavailable_hint")
                                        )
                                    }
                                }

                                Spacer(modifier = Modifier.height(BiliScriptSpacing.group))

                                BiliPrimaryButton(
                                    text = "一键唤起 B 站客户端确认登录",
                                    onClick = { onOneTapConfirm(qrState.session) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("auth_one_tap_bili_button")
                                )
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.related))
                                BiliSecondaryButton(
                                    text = "保存二维码并打开 B 站扫一扫",
                                    onClick = { onSaveAndScan(qrState.bitmap) },
                                    busy = savingQr,
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Outlined.QrCodeScanner,
                                            contentDescription = null,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("auth_save_and_scan_button")
                                )
                            }

                            QrLoginUiState.Expired -> {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("auth_qr_expired_box"),
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                                ) {
                                    BiliStatusDot(label = "二维码已过期", tone = BiliStatusTone.WARN)
                                    BiliPrimaryButton(
                                        text = "刷新二维码",
                                        onClick = onRefreshQr,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .testTag("auth_qr_expired_refresh_button")
                                    )
                                }
                            }

                            is QrLoginUiState.RiskVerification -> {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(BiliScriptRadius.md))
                                        .background(colors.warnSoft)
                                        .padding(BiliScriptSpacing.item)
                                        .testTag("auth_risk_verification_banner"),
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                ) {
                                    BiliStatusDot(label = "需要安全验证", tone = BiliStatusTone.WARN)
                                    Text(
                                        text = qrState.message,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                    if (!qrState.verifyUrl.isNullOrBlank()) {
                                        Text(
                                            text = Uri.parse(qrState.verifyUrl).host.orEmpty(),
                                            style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                            color = colors.textSecondary,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.testTag("auth_risk_verify_url")
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
                                    ) {
                                        BiliPrimaryButton(
                                            text = "前往安全验证",
                                            onClick = { onOpenRiskVerify(qrState.verifyUrl) },
                                            leadingIcon = {
                                                Icon(
                                                    imageVector = Icons.AutoMirrored.Outlined.OpenInNew,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(16.dp)
                                                )
                                            },
                                            modifier = Modifier
                                                .weight(1f)
                                                .testTag("auth_risk_verify_action")
                                        )
                                        BiliSecondaryButton(
                                            text = "刷新二维码",
                                            onClick = onRefreshQr,
                                            modifier = Modifier.weight(1f)
                                        )
                                    }
                                }
                            }

                            is QrLoginUiState.Error -> {
                                Column(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                                ) {
                                    BiliStatusDot(label = qrState.message, tone = BiliStatusTone.DANGER)
                                    BiliSecondaryButton(
                                        text = "重新获取二维码",
                                        onClick = onRefreshQr,
                                        modifier = Modifier.fillMaxWidth()
                                    )
                                }
                            }
                        }

                        if (!actionNotice.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.item))
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                    .background(if (actionIsError) colors.dangerSoft else colors.surface2)
                                    .padding(horizontal = BiliScriptSpacing.item, vertical = BiliScriptSpacing.related)
                                    .testTag("auth_action_notice")
                            ) {
                                Text(
                                    text = actionNotice,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (actionIsError) colors.danger else colors.textSecondary
                                )
                            }
                        }
                    }

                    BiliSectionHeader(title = "其他登录方式")
                    BiliSurfaceCard(
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(0.dp)
                    ) {
                        AuthFallbackRow(
                            title = "官方网页登录",
                            subtitle = "在隔离进程打开 B 站官方登录页，凭据直存系统密钥库并清除临时缓存",
                            icon = {
                                Icon(
                                    imageVector = Icons.Outlined.Language,
                                    contentDescription = null,
                                    tint = colors.accent,
                                    modifier = Modifier.size(20.dp)
                                )
                            },
                            busy = webLoginBusy,
                            onClick = onOpenOfficialWebLogin,
                            modifier = Modifier.testTag("auth_official_web_login_button")
                        )
                        HorizontalDivider(
                            color = colors.border,
                            thickness = 1.dp,
                            modifier = Modifier.padding(horizontal = BiliScriptSpacing.group)
                        )
                        AuthFallbackRow(
                            title = "手动粘贴 Cookie",
                            subtitle = "粘贴 SESSDATA、bili_jct、DedeUserID 及可选 ac_time_value",
                            icon = {
                                Icon(
                                    imageVector = Icons.Outlined.Code,
                                    contentDescription = null,
                                    tint = colors.accent,
                                    modifier = Modifier.size(20.dp)
                                )
                            },
                            busy = false,
                            onClick = onOpenManualCookie,
                            modifier = Modifier.testTag("auth_manual_cookie_button")
                        )
                    }
                }
            }
        }
    }

@Composable
private fun AuthFallbackRow(
    title: String,
    subtitle: String,
    icon: @Composable () -> Unit,
    busy: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = BiliScriptTheme.colors
    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(enabled = !busy, role = Role.Button, onClick = onClick)
            .padding(horizontal = BiliScriptSpacing.group, vertical = BiliScriptSpacing.item),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
    ) {
        icon()
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(BiliScriptSpacing.detail))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colors.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (busy) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = colors.accent
            )
        } else {
            Icon(
                imageVector = Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = colors.textFaint,
                modifier = Modifier.size(20.dp)
            )
        }
    }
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
    AlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.imePadding().testTag("auth_manual_cookie_dialog"),
        shape = RoundedCornerShape(BiliScriptRadius.xl),
        containerColor = colors.elevated,
        titleContentColor = colors.textPrimary,
        textContentColor = colors.textSecondary,
        tonalElevation = 0.dp,
        title = {
            Text(
                text = "手动粘贴 Cookie",
                style = MaterialTheme.typography.titleLarge,
                color = colors.textPrimary
            )
        },
        text = {
            Column(
                modifier = Modifier.biliVerticalScroll(),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                Text(
                    text = "需包含 SESSDATA、bili_jct、DedeUserID，凭据仅保存于本机 Android Keystore。可从已登录 B 站的浏览器复制完整 Cookie 粘贴到下方。",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary
                )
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
                if (!errorMessage.isNullOrBlank()) {
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.danger,
                        modifier = Modifier.testTag("auth_manual_cookie_error")
                    )
                }
            }
        },
        confirmButton = {
            BiliPrimaryButton(
                text = "验证并保存",
                onClick = onSubmit,
                enabled = cookieInput.isNotBlank() && !submitting,
                busy = submitting,
                modifier = Modifier.testTag("auth_manual_cookie_submit")
            )
        },
        dismissButton = {
            BiliSecondaryButton(
                text = "取消",
                onClick = onDismiss,
                enabled = !submitting
            )
        }
    )
}
