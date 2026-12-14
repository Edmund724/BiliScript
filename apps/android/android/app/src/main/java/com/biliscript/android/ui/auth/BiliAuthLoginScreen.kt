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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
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
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.QrGenerateResult
import com.biliscript.android.auth.QrPollResult
import com.biliscript.android.auth.generateQrBitmap
import com.biliscript.android.auth.isSafeOfficialHttpsUrl
import com.biliscript.android.auth.launchBiliAppConfirm
import com.biliscript.android.auth.launchBiliAppScanner
import com.biliscript.android.auth.saveQrBitmapToGallery
import com.biliscript.android.authLoginIntent
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliDangerButton
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSectionHeader
import com.biliscript.android.ui.theme.BiliStatusDot
import com.biliscript.android.ui.theme.BiliStatusTone
import com.biliscript.android.ui.theme.BiliSurfaceCard
import com.biliscript.android.ui.theme.BiliTouchIconButton
import com.biliscript.android.ui.theme.codeTextStyle
import com.biliscript.android.ui.theme.tabularNumberStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
    authManager: BiliAuthManager,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val settings by store.settings.collectAsState()
    val accountState by store.accountState.collectAsState()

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
    var resumePollTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(authManager, store) {
        authManager.initialize(store)
    }

    val clearWebLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) {}

    val webLoginLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) return@rememberLauncherForActivityResult
        webLoginBusy = true
        actionNotice = null
        actionIsError = false
        scope.launch {
            val completed = authManager.completeWebViewLogin(data, store)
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
            if (event == Lifecycle.Event.ON_RESUME) {
                resumePollTick++
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    suspend fun pollOnce(qrcodeKey: String): Boolean {
        return when (val poll = authManager.pollQrCode(qrcodeKey, store)) {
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
    LaunchedEffect(activeQrKey, accountState) {
        val key = activeQrKey ?: return@LaunchedEffect
        if (accountState is AuthAccountState.Authenticated) return@LaunchedEffect
        while (isActive) {
            delay(2500L)
            if (!pollOnce(key)) break
        }
    }

    LaunchedEffect(resumePollTick) {
        if (resumePollTick == 0) return@LaunchedEffect
        val key = (qrState as? QrLoginUiState.Ready)?.session?.qrcodeKey ?: return@LaunchedEffect
        if (accountState is AuthAccountState.Authenticated) return@LaunchedEffect
        pollOnce(key)
    }

    BiliAuthLoginContent(
        accountState = accountState,
        qrState = qrState,
        actionNotice = actionNotice,
        actionIsError = actionIsError,
        savingQr = savingQr,
        webLoginBusy = webLoginBusy,
        onBack = onBack,
        onRefreshQr = { qrReloadToken++ },
        onOneTapConfirm = { qrUrl ->
            actionNotice = null
            actionIsError = false
            val launched = launchBiliAppConfirm(context, qrUrl)
            if (!launched) {
                actionNotice = "未检测到 B 站客户端，请使用下方「官方网页登录」或「手动粘贴 Cookie」。"
                actionIsError = true
            } else {
                actionNotice = "已跳转 B 站客户端，确认后返回本页将自动完成登录。"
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
                        "二维码已保存到相册「BiliScript」，未检测到 B 站客户端，可改用其他设备扫码或下方登录方式。"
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
                webLoginLauncher.launch(authLoginIntent(context, settings.readerTheme, settings.readerPalette))
            }
        },
        onOpenOfficialWebLogin = {
            actionNotice = null
            actionIsError = false
            runCatching {
                webLoginLauncher.launch(authLoginIntent(context, settings.readerTheme, settings.readerPalette))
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
                        rawRefreshToken = manualRefreshToken.ifBlank { null },
                        store = store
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
                authManager.logout(store) {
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
    onBack: () -> Unit,
    onRefreshQr: () -> Unit,
    onOneTapConfirm: (qrUrl: String) -> Unit,
    onSaveAndScan: (bitmap: Bitmap) -> Unit,
    onOpenRiskVerify: (verifyUrl: String?) -> Unit,
    onOpenOfficialWebLogin: () -> Unit,
    onOpenManualCookie: () -> Unit,
    onRequestLogout: () -> Unit
) {
    val colors = BiliScriptTheme.colors

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .testTag("auth_login_screen"),
        color = colors.canvas
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Surface(
                color = colors.card,
                tonalElevation = 0.dp,
                shadowElevation = 0.dp
            ) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = BiliScriptSpacing.sm, vertical = BiliScriptSpacing.xs),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        BiliTouchIconButton(
                            onClick = onBack,
                            contentDescription = "返回",
                            modifier = Modifier.testTag("auth_back_button")
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = null
                            )
                        }
                        Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                        Text(
                            text = "登录 B 站账号",
                            style = MaterialTheme.typography.titleLarge,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    HorizontalDivider(color = colors.border, thickness = 1.dp)
                }
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .navigationBarsPadding()
                    .padding(BiliScriptSpacing.lg),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.lg)
            ) {
                if (accountState is AuthAccountState.Authenticated) {
                    BiliSurfaceCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("auth_already_logged_in_card")
                    ) {
                        BiliStatusDot(label = "已登录", tone = BiliStatusTone.SUCCESS)
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                        Text(
                            text = accountState.uname,
                            style = MaterialTheme.typography.headlineSmall,
                            color = colors.textPrimary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.xs))
                        Text(
                            text = "UID ${accountState.mid}",
                            style = tabularNumberStyle(MaterialTheme.typography.bodySmall),
                            color = colors.textSecondary
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.lg))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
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
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = null,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        )
                        Spacer(modifier = Modifier.height(BiliScriptSpacing.md))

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
                                        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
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
                                            .padding(BiliScriptSpacing.sm)
                                            .testTag("auth_qr_image_box"),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Image(
                                            bitmap = qrState.bitmap.asImageBitmap(),
                                            contentDescription = "B 站登录二维码",
                                            modifier = Modifier.fillMaxSize()
                                        )
                                    }
                                    Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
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
                                }

                                Spacer(modifier = Modifier.height(BiliScriptSpacing.lg))

                                BiliPrimaryButton(
                                    text = "一键唤起 B 站客户端确认登录",
                                    onClick = { onOneTapConfirm(qrState.session.url) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .testTag("auth_one_tap_bili_button")
                                )
                                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                                BiliSecondaryButton(
                                    text = "保存二维码并打开 B 站扫一扫",
                                    onClick = { onSaveAndScan(qrState.bitmap) },
                                    busy = savingQr,
                                    leadingIcon = {
                                        Icon(
                                            imageVector = Icons.Rounded.QrCodeScanner,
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
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                                        .padding(BiliScriptSpacing.md)
                                        .testTag("auth_risk_verification_banner"),
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                                ) {
                                    BiliStatusDot(label = "需要安全验证", tone = BiliStatusTone.WARN)
                                    Text(
                                        text = qrState.message,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colors.textPrimary
                                    )
                                    if (!qrState.verifyUrl.isNullOrBlank()) {
                                        Text(
                                            text = qrState.verifyUrl,
                                            style = codeTextStyle(MaterialTheme.typography.bodySmall),
                                            color = colors.textSecondary,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.testTag("auth_risk_verify_url")
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                                    ) {
                                        BiliPrimaryButton(
                                            text = "前往安全验证",
                                            onClick = { onOpenRiskVerify(qrState.verifyUrl) },
                                            leadingIcon = {
                                                Icon(
                                                    imageVector = Icons.AutoMirrored.Rounded.OpenInNew,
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
                                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
                            Spacer(modifier = Modifier.height(BiliScriptSpacing.md))
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                    .background(if (actionIsError) colors.dangerSoft else colors.surface2)
                                    .padding(horizontal = BiliScriptSpacing.md, vertical = BiliScriptSpacing.sm)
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
                                    imageVector = Icons.Rounded.Language,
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
                            modifier = Modifier.padding(horizontal = BiliScriptSpacing.lg)
                        )
                        AuthFallbackRow(
                            title = "手动粘贴 Cookie",
                            subtitle = "粘贴 SESSDATA、bili_jct、DedeUserID 及可选 ac_time_value",
                            icon = {
                                Icon(
                                    imageVector = Icons.Rounded.Code,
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
            .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.md)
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
            Spacer(modifier = Modifier.height(2.dp))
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
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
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
        modifier = Modifier.testTag("auth_manual_cookie_dialog"),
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
            Column(verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)) {
                Text(
                    text = "需包含 SESSDATA、bili_jct、DedeUserID，凭据仅保存于本机 Android Keystore。",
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
                    shape = RoundedCornerShape(BiliScriptRadius.md),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2,
                        unfocusedContainerColor = colors.surface2,
                        focusedBorderColor = colors.accent,
                        unfocusedBorderColor = colors.border,
                        cursorColor = colors.accent
                    )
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
                    shape = RoundedCornerShape(BiliScriptRadius.md),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2,
                        unfocusedContainerColor = colors.surface2,
                        focusedBorderColor = colors.accent,
                        unfocusedBorderColor = colors.border,
                        cursorColor = colors.accent
                    )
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
