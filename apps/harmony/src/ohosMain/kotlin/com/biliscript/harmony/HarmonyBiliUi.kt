@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.backhandler.BackHandler
import com.biliscript.mobile.core.BiliLibraryPage
import com.biliscript.mobile.core.QrPollStep
import com.biliscript.mobile.core.runQrLoginPolling
import com.biliscript.mobile.me.*
import com.biliscript.mobile.settings.SettingsSecretField
import com.biliscript.mobile.theme.BiliConfirmDialog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val BILI_OFFICIAL_WEB_LOGIN_URL = "https://passport.bilibili.com/h5-app/passport/login"

private fun formatEpochSeconds(seconds: Long): String {
    if (seconds <= 0L) return ""
    // 简洁 UTC+8 日期时间格式化，无外部日期库依赖。
    val localSec = seconds + 8L * 3600L
    val days = localSec / 86400L
    val rem = ((localSec % 86400L) + 86400L) % 86400L
    val hour = (rem / 3600L).toInt()
    val minute = ((rem % 3600L) / 60L).toInt()
    val z = days + 719468L
    val era = (if (z >= 0) z else z - 146096L) / 146097L
    val doe = (z - era * 146097L).toInt()
    val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
    val y = yoe + era * 400L
    val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    val mp = (5 * doy + 2) / 153
    val d = doy - (153 * mp + 2) / 5 + 1
    val m = mp + (if (mp < 10) 3 else -9)
    val year = y + if (m <= 2) 1 else 0
    fun two(v: Int): String = if (v < 10) "0$v" else "$v"
    return "$year-${two(m)}-${two(d)} ${two(hour)}:${two(minute)}"
}

@Composable
internal fun HarmonyMeProfile(
    account: HarmonyBiliAccount?,
    onOpenVideo: (String) -> Unit,
    onOpenModels: () -> Unit,
    onOpenSettings: () -> Unit
) {
    val scope = rememberCoroutineScope()
    val state = account?.state ?: AuthAccountState.Anonymous
    var selectedPage by rememberSaveable { mutableStateOf<BiliLibraryPage?>(null) }
    var loginOpen by rememberSaveable { mutableStateOf(false) }
    var officialError by remember { mutableStateOf<String?>(null) }
    val logout = rememberAccountLogout(state)

    val openLogin = {
        if (account != null) {
            if (account.paused) account.restore() else loginOpen = true
        }
    }

    if (loginOpen && account != null) {
        HarmonyBiliLoginScreen(
            account = account,
            onBack = { loginOpen = false }
        )
        return
    }

    val page = selectedPage
    if (page == null) {
        MeTabContent(
            accountState = state,
            onRefreshAccount = { account?.refresh() },
            onOpenAuthLogin = openLogin,
            onOpenWatchHistory = { selectedPage = BiliLibraryPage.HISTORY },
            onOpenFavorites = { selectedPage = BiliLibraryPage.FAVORITES },
            onOpenWatchLater = { selectedPage = BiliLibraryPage.LATER },
            onOpenSettings = onOpenSettings,
            onRequestLogout = logout::request,
            onOpenModels = onOpenModels
        )
    } else {
        val back = {
            officialError = null
            selectedPage = null
        }
        BackHandler(!logout.visible && account?.notice == null, back)
        val libraryHost = remember {
            LibraryHost(
                formatViewedAt = ::formatEpochSeconds,
                backHandler = { enabled, action -> BackHandler(enabled, action) }
            )
        }
        val openOfficial: () -> Unit = {
            scope.launch {
                val res = HarmonyHostBridge.openUrl(page.official)
                officialError = if (res.ok) null else (res.error ?: "无法打开官方网页")
            }
        }
        val selectVideo: (String) -> Unit = { input ->
            selectedPage = null
            onOpenVideo(input)
        }
        val currentLibrary = account?.library
        CompositionLocalProvider(LocalLibraryHost provides libraryHost) {
            key((state as? AuthAccountState.Authenticated)?.mid) {
                when (page) {
                    BiliLibraryPage.FAVORITES -> FavoritesContent(
                        accountState = state,
                        loadFolders = {
                            currentLibrary?.folders()
                                ?: Result.failure(IllegalStateException("请先登录 B 站账号。"))
                        },
                        loadPreview = { folder ->
                            currentLibrary?.preview(folder)
                                ?: Result.failure(IllegalStateException("请先登录 B 站账号。"))
                        },
                        loadVideos = { folder, pageNum, query ->
                            currentLibrary?.videos(folder, pageNum, query)
                                ?: Result.failure(IllegalStateException("请先登录 B 站账号。"))
                        },
                        officialError = officialError,
                        onBack = back,
                        onOpenVideo = selectVideo,
                        onOpenAuthLogin = openLogin,
                        onOpenOfficialWeb = openOfficial
                    )
                    BiliLibraryPage.HISTORY -> WatchHistoryList(
                        accountState = state,
                        loadPage = { cursor, size ->
                            currentLibrary?.history(cursor, size)
                                ?: Result.failure(IllegalStateException("请先登录 B 站账号。"))
                        },
                        officialError = officialError,
                        onBack = back,
                        onOpenVideo = selectVideo,
                        onOpenAuthLogin = openLogin,
                        onOpenOfficialWeb = openOfficial
                    )
                    BiliLibraryPage.LATER -> WatchLaterList(
                        accountState = state,
                        loadPage = { pageNum, size, query ->
                            currentLibrary?.watchLater(pageNum, size, query)
                                ?: Result.failure(IllegalStateException("请先登录 B 站账号。"))
                        },
                        officialError = officialError,
                        onBack = back,
                        onOpenVideo = selectVideo,
                        onOpenAuthLogin = openLogin,
                        onOpenOfficialWeb = openOfficial
                    )
                }
            }
        }
    }

    logout.Dialog(current = { account?.state ?: AuthAccountState.Anonymous }) {
        account?.logout()
    }

    account?.notice?.let { message ->
        val loggedIn = state is AuthAccountState.Authenticated
        BiliConfirmDialog(
            title = "B 站账号",
            message = message,
            confirmLabel = if (account.paused || loggedIn) "重试" else "重新登录",
            onConfirm = {
                account.dismissNotice()
                if (loggedIn) account.refresh() else openLogin()
            },
            onDismiss = account::dismissNotice
        )
    }
}

@Composable
private fun HarmonyBiliLoginScreen(
    account: HarmonyBiliAccount,
    onBack: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var manualOpen by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    var actionNotice by remember { mutableStateOf<String?>(null) }
    var actionIsError by remember { mutableStateOf(false) }
    val logout = rememberAccountLogout(account.state)

    BackHandler(!manualOpen && !logout.visible, onBack)

    val eligible = account.state == AuthAccountState.Anonymous && !account.paused
    var qrState by remember(revision, eligible) { mutableStateOf<QrLoginUiState>(QrLoginUiState.Loading) }

    LaunchedEffect(revision, manualOpen, eligible) {
        if (manualOpen || !eligible) return@LaunchedEffect
        try {
            val ready = when (val current = qrState) {
                QrLoginUiState.Loading -> {
                    val code = withContext(Dispatchers.Default) { requestHarmonyLoginQr() }
                    val bitmap = withContext(Dispatchers.Default) { renderHarmonyQrBitmap(code) }
                    QrLoginUiState.Ready(code, bitmap).also { qrState = it }
                }
                is QrLoginUiState.Ready -> current
                else -> return@LaunchedEffect
            }
            val currentRevision = revision
            runQrLoginPolling(
                shouldContinue = { !manualOpen && eligible && revision == currentRevision },
                pollOnce = {
                    when (val result = withContext(Dispatchers.Default) { pollHarmonyLoginQr(ready.session) }) {
                        HarmonyBiliScanResult.Waiting -> QrPollStep.Waiting
                        HarmonyBiliScanResult.Scanned -> QrPollStep.Scanned
                        HarmonyBiliScanResult.Expired -> QrPollStep.Expired
                        HarmonyBiliScanResult.Verification -> QrPollStep.RiskVerification(
                            BILI_OFFICIAL_WEB_LOGIN_URL,
                            "B 站需要安全验证，请在系统浏览器完成验证后刷新二维码，或手动粘贴 Cookie。"
                        )
                        is HarmonyBiliScanResult.Approved -> QrPollStep.Approved(result.credentials)
                    }
                },
                onScanned = { qrState = ready.copy(scanned = true) },
                onExpired = { qrState = QrLoginUiState.Expired },
                onRiskVerification = { verifyUrl, message ->
                    qrState = QrLoginUiState.RiskVerification(verifyUrl, message)
                },
                onApproved = { credentials ->
                    val issue = account.login(credentials)
                    if (issue == null) {
                        onBack()
                    } else {
                        qrState = QrLoginUiState.Error(issue)
                    }
                }
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            qrState = QrLoginUiState.Error("无法获取或确认二维码状态，请检查网络后重试。")
        }
    }

    val displayedQr = if (account.paused) {
        QrLoginUiState.Error("账号访问已暂停，点击刷新时会先恢复账号状态。")
    } else {
        qrState
    }

    fun openOfficialInBrowser(targetUrl: String?) {
        val url = targetUrl?.takeIf { it.startsWith("https://") } ?: BILI_OFFICIAL_WEB_LOGIN_URL
        scope.launch {
            val res = HarmonyHostBridge.openUrl(url)
            actionIsError = !res.ok
            actionNotice = if (res.ok) {
                "已打开官方网页。完成安全验证后返回刷新二维码，或复制 Cookie 登录。"
            } else {
                res.error ?: "无法打开系统浏览器"
            }
        }
    }

    BiliLoginPage(
        accountState = account.state,
        qrState = displayedQr,
        onBack = onBack,
        onRefreshQr = {
            actionNotice = null
            if (account.paused) account.restore() else revision++
        },
        onOpenRiskVerify = ::openOfficialInBrowser,
        onOpenOfficialWebLogin = { openOfficialInBrowser(BILI_OFFICIAL_WEB_LOGIN_URL) },
        onOpenManualCookie = { manualOpen = true },
        onRequestLogout = logout::request,
        webSubtitle = "在系统浏览器访问 B 站官方登录页完成安全验证",
        manualSubtitle = "粘贴 SESSDATA、bili_jct 和 DedeUserID（仅存于系统安全存储）",
        qrHint = null,
        actionNotice = actionNotice,
        actionIsError = actionIsError
    )

    if (manualOpen) {
        HarmonyManualCookieDialog(
            account = account,
            onDismiss = { manualOpen = false },
            onSuccess = {
                manualOpen = false
                onBack()
            }
        )
    }

    logout.Dialog(current = { account.state }) {
        account.logout()
        onBack()
    }
}

@Composable
private fun HarmonyManualCookieDialog(
    account: HarmonyBiliAccount,
    onDismiss: () -> Unit,
    onSuccess: () -> Unit
) {
    val text = remember { TextFieldState() }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    DisposableEffect(text) {
        onDispose { text.edit { replace(0, length, "") } }
    }

    ManualCookieDialog(
        instructions = "请粘贴本人 B 站账号 Cookie，需包含 SESSDATA、bili_jct、DedeUserID。仅将只读凭据保存在本机 AssetStoreKit 安全存储。",
        canSubmit = text.text.isNotBlank(),
        submitting = busy,
        errorMessage = error,
        onSubmit = {
            val credentials = parseHarmonyManualCredentials(text.text.toString())
            if (credentials == null) {
                error = "登录字段缺失或格式有误，请重新复制完整的 Cookie。"
            } else {
                busy = true
                error = null
                scope.launch {
                    try {
                        error = account.login(credentials)
                        if (error == null) onSuccess()
                    } finally {
                        busy = false
                    }
                }
            }
        },
        onDismiss = { if (!busy) onDismiss() }
    ) {
        SettingsSecretField(
            label = "Cookie",
            state = text,
            enabled = !busy,
            fieldTestTag = "auth_manual_cookie_input"
        )
    }
}
