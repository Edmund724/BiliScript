package com.biliscript.android.auth

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.biliscript.android.BILI_ORIGIN
import com.biliscript.android.BILI_REFERER
import com.biliscript.android.BILI_USER_AGENT
import com.biliscript.android.BILI_RISK_MESSAGE
import com.biliscript.android.BiliRequests
import com.biliscript.android.EXTRA_RESULT_BILI_JCT
import com.biliscript.android.EXTRA_RESULT_BUVID3
import com.biliscript.android.EXTRA_RESULT_BUVID4
import com.biliscript.android.EXTRA_RESULT_DEDE_USER_ID
import com.biliscript.android.EXTRA_RESULT_DEDE_USER_ID_CK_MD5
import com.biliscript.android.EXTRA_RESULT_REFRESH_TOKEN
import com.biliscript.android.EXTRA_RESULT_SESSDATA
import com.biliscript.android.biliClientPackages
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.isTrustedBiliClient
import com.biliscript.android.model.AuthAccountState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import java.security.KeyFactory
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

internal const val BILIBILI_CORRESPOND_PUBLIC_KEY_PEM = """-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----"""

private const val REFRESH_CHECK_INTERVAL_MS = 12L * 60 * 60 * 1000
internal const val BILI_CONFIRM_REQUEST = 1
private const val QR_GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
private const val QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
private const val COOKIE_INFO_URL = "https://passport.bilibili.com/x/passport-login/web/cookie/info"
private const val CORRESPOND_BASE_URL = "https://www.bilibili.com/correspond/1/"
private const val COOKIE_REFRESH_URL = "https://passport.bilibili.com/x/passport-login/web/cookie/refresh"
private const val CONFIRM_REFRESH_URL = "https://passport.bilibili.com/x/passport-login/web/confirm/refresh"
private const val FINGER_SPI_URL = "https://api.bilibili.com/x/frontend/finger/spi"
private const val NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
private val REFRESH_CSRF_REGEX = Regex("""<div\s+id=["']1-name["'][^>]*>([^<]+)</div>""")

internal class QrGenerateResult private constructor(val url: String, val qrcodeKey: String) {
    companion object {
        fun parse(url: String, key: String): QrGenerateResult? {
            if (url.substringBefore('?') !in setOf(
                    "https://account.bilibili.com/h5/account-h5/auth/scan-web",
                    "https://passport.bilibili.com/h5-app/passport/login/scan"
                )
            ) return null
            if (!key.matches(Regex("[a-zA-Z0-9_-]+"))) return null
            val parameters = url.substringAfter('?', "").split('&')
            val names = mutableSetOf<String>()
            for (parameter in parameters) {
                val name = parameter.substringBefore('=')
                if ('=' !in parameter || !names.add(name)) return null
                val value = parameter.substringAfter('=')
                when (name) {
                    "qrcode_key" -> if (value != key) return null
                    "callback" -> if (value != "close") return null
                    "navhide" -> if (value != "1") return null
                    "from" -> if (!value.matches(Regex("[a-zA-Z0-9_-]*"))) return null
                    else -> return null
                }
            }
            if ("qrcode_key" !in names) return null
            return QrGenerateResult(url, key)
        }
    }
}

internal sealed interface QrPollResult {
    data object WaitingScan : QrPollResult
    data object ScannedAwaitingConfirm : QrPollResult
    data object Expired : QrPollResult
    data class RiskVerificationRequired(
        val verifyUrl: String?,
        val message: String
    ) : QrPollResult
    data class Authenticated(
        val credentials: BiliCredentials,
        val account: AuthAccountState.Authenticated
    ) : QrPollResult
    data class Failed(val message: String) : QrPollResult
}

internal sealed interface SessionRefreshResult {
    data object NotNeeded : SessionRefreshResult
    data object SkippedThrottled : SessionRefreshResult
    data object NoRefreshToken : SessionRefreshResult
    data class Refreshed(val credentials: BiliCredentials) : SessionRefreshResult
    data class Failed(val message: String) : SessionRefreshResult
}

internal fun computeCorrespondPath(
    timestampMs: Long,
    publicKeyPem: String = BILIBILI_CORRESPOND_PUBLIC_KEY_PEM
): String {
    val body = publicKeyPem
        .replace("-----BEGIN PUBLIC KEY-----", "")
        .replace("-----END PUBLIC KEY-----", "")
        .replace(Regex("""\s+"""), "")
    val keyBytes = Base64.getDecoder().decode(body)
    val publicKey = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(keyBytes))
    val cipher = Cipher.getInstance("RSA/ECB/OAEPPadding")
    val oaepSpec = OAEPParameterSpec(
        "SHA-256",
        "MGF1",
        MGF1ParameterSpec.SHA256,
        PSource.PSpecified.DEFAULT
    )
    cipher.init(Cipher.ENCRYPT_MODE, publicKey, oaepSpec)
    val encrypted = cipher.doFinal("refresh_$timestampMs".toByteArray(Charsets.UTF_8))
    return encrypted.joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
}

internal fun extractRefreshCsrf(html: String): String? =
    REFRESH_CSRF_REGEX.find(html)?.groupValues?.get(1)?.trim()?.ifEmpty { null }

internal fun QrGenerateResult.buildBiliQrDeepLink(): Uri =
    Uri.parse("bilibili://browser?url=${URLEncoder.encode(url, "UTF-8")}")

internal fun isSafeOfficialHttpsUrl(raw: String?): Boolean {
    if (raw.isNullOrBlank()) return false
    if (raw.any { it == '\\' || it.code < 0x20 || it.code == 0x7F }) return false
    val url = raw.trim().toHttpUrlOrNull() ?: return false
    if (!url.isHttps || url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty()) {
        return false
    }
    val host = url.host.lowercase()
    return host == "bilibili.com" || host.endsWith(".bilibili.com") ||
        host == "biligame.com" || host.endsWith(".biligame.com")
}

private fun biliAppConfirmIntents(context: Context, session: QrGenerateResult): Sequence<Intent> {
    val deepLink = session.buildBiliQrDeepLink()
    return biliClientPackages.asSequence()
        .filter { isTrustedBiliClient(context, it) }
        .map { Intent(Intent.ACTION_VIEW, deepLink).setPackage(it) }
        .filter { it.resolveActivity(context.packageManager) != null }
}

internal fun launchBiliAppScanner(context: Context): Boolean {
    val scanUri = Uri.parse("bilibili://qrcode")
    for (pkg in biliClientPackages) {
        val scanIntent = Intent(Intent.ACTION_VIEW, scanUri)
            .setPackage(pkg)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (scanIntent.resolveActivity(context.packageManager) != null) {
            try {
                context.startActivity(scanIntent)
                return true
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
        val launchIntent = context.packageManager.getLaunchIntentForPackage(pkg)
            ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (launchIntent != null) {
            try {
                context.startActivity(launchIntent)
                return true
            } catch (_: ActivityNotFoundException) {
            } catch (_: SecurityException) {
            }
        }
    }
    return false
}

internal class BiliAuthManager(
    context: Context,
    val credentialStore: BiliCredentialStore,
    client: OkHttpClient = OkHttpClient(),
    private val clockMs: () -> Long = System::currentTimeMillis,
    internal val requests: BiliRequests = BiliRequests(),
    private val confirmIntents: (Context, QrGenerateResult) -> Sequence<Intent> = ::biliAppConfirmIntents
) {
    private sealed interface NavProbeOutcome {
        data class Authenticated(val account: AuthAccountState.Authenticated) : NavProbeOutcome
        data object Unauthenticated : NavProbeOutcome
        data object NetworkOrUnknown : NavProbeOutcome
    }

    internal val appContext: Context = context.applicationContext
    // 手动注入 Cookie 头的鉴权请求严禁自动跟随跳转，避免重定向导致凭据泄露。
    internal val secureClient: OkHttpClient = client.newBuilder()
        .apply { interceptors().add(0, requests) }
        .followRedirects(false)
        .followSslRedirects(false)
        .cookieJar(CookieJar.NO_COOKIES)
        .build()
    private val refreshMutex = Mutex()
    private var lastRefreshAttempt: Pair<Long, Long>? = null
    private val stateLock = Any()
    private val sessionEpoch = AtomicLong(0L)
    private val loaded = AtomicBoolean(false)
    private val cachedCredentials = AtomicReference<BiliCredentials?>(null)
    private val _accountState = MutableStateFlow<AuthAccountState>(AuthAccountState.Anonymous)

    val accountState: StateFlow<AuthAccountState> = _accountState.asStateFlow()

    private fun buildInitialAccountState(creds: BiliCredentials?): AuthAccountState {
        if (creds == null) return AuthAccountState.Anonymous
        val mid = creds.midOrZero()
        return AuthAccountState.Authenticated(
            mid = mid,
            uname = creds.uname?.takeIf { it.isNotBlank() } ?: "UID ${creds.dedeUserId}",
            faceUrl = creds.faceUrl
        )
    }

    private fun ensureLoadedFromStore(): BiliCredentials? {
        if (loaded.get()) {
            return cachedCredentials.get()
        }
        val epochBefore = sessionEpoch.get()
        val fromDisk = credentialStore.read()
        return synchronized(stateLock) {
            if (loaded.get() || sessionEpoch.get() != epochBefore) {
                cachedCredentials.get()
            } else {
                loaded.set(true)
                cachedCredentials.set(fromDisk)
                _accountState.value = buildInitialAccountState(fromDisk)
                fromDisk
            }
        }
    }

    suspend fun initialize(): AuthAccountState = withContext(Dispatchers.IO) {
        ensureLoadedFromStore()
        _accountState.value
    }

    fun currentAuthCookies(): Map<String, String> =
        credentialStore.toCookieMap(ensureLoadedFromStore())

    fun hasStoredSession(): Boolean = cachedCredentials.get() != null

    private fun biliRequest(url: String, includeOrigin: Boolean = true): Request.Builder =
        Request.Builder()
            .url(url)
            .header("User-Agent", BILI_USER_AGENT)
            .header("Referer", BILI_REFERER)
            .apply {
                if (includeOrigin) header("Origin", BILI_ORIGIN)
            }

    fun launchBiliAppConfirm(activity: Activity, session: QrGenerateResult): Boolean {
        for (intent in confirmIntents(activity, session)) {
            try {
                // finishActivity 需要启动时的请求码，登录结果仍以二维码轮询为准。
                activity.startActivityForResult(intent, BILI_CONFIRM_REQUEST)
                return true
            } catch (_: ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                continue
            }
        }
        return false
    }

    suspend fun generateQrCode(): Result<QrGenerateResult> = withContext(Dispatchers.IO) {
        runCatching {
            val request = biliRequest(QR_GENERATE_URL).build()
            secureClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) error("二维码获取失败，HTTP ${response.code}")
                val json = JSONObject(response.body?.string().orEmpty())
                val code = json.optInt("code", -1)
                if (code != 0) error(json.optString("message").ifBlank { "二维码获取失败（$code）" })
                val data = json.getJSONObject("data")
                QrGenerateResult.parse(data.optString("url"), data.optString("qrcode_key"))
                    ?: error("B 站返回的登录地址无效，请刷新二维码或使用官方网页登录。")
            }
        }.onFailure { if (it is CancellationException) throw it }
    }

    suspend fun pollQrCode(
        qrcodeKey: String
    ): QrPollResult = withContext(Dispatchers.IO) {
        runCatching {
            val pollUrl = "$QR_POLL_URL?qrcode_key=${URLEncoder.encode(qrcodeKey, "UTF-8")}"
            val request = biliRequest(pollUrl).build()
            secureClient.executeCancellable(request).use { response ->
                if (!response.isSuccessful) {
                    return@runCatching QrPollResult.Failed("轮询登录状态失败，HTTP ${response.code}")
                }
                val setCookies = response.headers("Set-Cookie")
                val rawBody = response.body?.string().orEmpty()
                val json = JSONObject(rawBody)
                if (json.optInt("code", -1) != 0) {
                    return@runCatching QrPollResult.Failed(
                        json.optString("message").ifBlank { "登录状态查询失败，请重试。" }
                    )
                }
                val data = json.optJSONObject("data")
                    ?: return@runCatching QrPollResult.Failed("登录响应缺少数据，请重试。")

                val topStatus = json.optInt("status", -1)
                val dataStatus = data.optInt("status", -1)
                val callbackUrl = data.optString("url").trim().ifEmpty { null }
                if (topStatus == 2 || dataStatus == 2) {
                    requests.pause()
                    val safeUrl = callbackUrl?.takeIf(::isSafeOfficialHttpsUrl)
                    return@runCatching QrPollResult.RiskVerificationRequired(
                        verifyUrl = safeUrl,
                        message = "当前账号触发 B 站安全风险验证，请完成官方安全验证或改用官方网页登录。"
                    )
                }

                when (val pollCode = data.optInt("code", -1)) {
                    86101 -> QrPollResult.WaitingScan
                    86090 -> QrPollResult.ScannedAwaitingConfirm
                    86038 -> QrPollResult.Expired
                    0 -> {
                        val refreshToken = data.optString("refresh_token").trim().ifEmpty { null }
                        val extracted = extractCredentialsFromResponse(
                            setCookies,
                            callbackUrl?.takeIf(::isSafeOfficialHttpsUrl),
                            refreshToken
                        )
                        if (extracted == null) {
                            val looksLikeRisk = callbackUrl != null && (
                                callbackUrl.contains("risk", ignoreCase = true) ||
                                    callbackUrl.contains("verify", ignoreCase = true) ||
                                    callbackUrl.contains("security", ignoreCase = true)
                                )
                            if (looksLikeRisk) {
                                requests.pause()
                                return@runCatching QrPollResult.RiskVerificationRequired(
                                    verifyUrl = callbackUrl?.takeIf(::isSafeOfficialHttpsUrl),
                                    message = "当前登录需完成 B 站二次安全验证，请按提示完成验证或改用官方网页登录。"
                                )
                            }
                            return@runCatching QrPollResult.Failed("扫码已确认，但未收到完整的登录凭据，请刷新二维码或改用官方网页登录。")
                        }
                        val (saved, account) = completeLogin(extracted, rejectIfUnauthenticated = true)
                        QrPollResult.Authenticated(saved, account)
                    }
                    else -> QrPollResult.Failed(
                        data.optString("message").ifBlank { "扫码登录失败（$pollCode），请重试。" }
                    )
                }
            }
        }.getOrElse { error ->
            if (error is CancellationException) throw error
            if (requests.paused) QrPollResult.RiskVerificationRequired(null, BILI_RISK_MESSAGE)
            else QrPollResult.Failed(error.message?.takeIf { it.isNotBlank() } ?: "网络异常，无法查询扫码状态。")
        }
    }

    suspend fun completeWebViewLogin(
        resultData: Intent
    ): Result<AuthAccountState.Authenticated> = withContext(Dispatchers.IO) {
        runCatching {
            val sessdata = resultData.getStringExtra(EXTRA_RESULT_SESSDATA)?.let(::sanitizeRawCredential).orEmpty()
            val biliJct = resultData.getStringExtra(EXTRA_RESULT_BILI_JCT)?.let(::sanitizeRawCredential).orEmpty()
            val dedeUserId = resultData.getStringExtra(EXTRA_RESULT_DEDE_USER_ID)?.let(::sanitizeRawCredential).orEmpty()
            require(sessdata.isNotBlank() && biliJct.isNotBlank() && dedeUserId.isNotBlank()) {
                "官方网页登录未返回完整凭据，请重试。"
            }
            val creds = BiliCredentials(
                sessdata = sessdata,
                biliJct = biliJct,
                dedeUserId = dedeUserId,
                dedeUserIdCkMd5 = resultData.getStringExtra(EXTRA_RESULT_DEDE_USER_ID_CK_MD5)
                    ?.let(::sanitizeRawCredential)?.ifEmpty { null },
                refreshToken = resultData.getStringExtra(EXTRA_RESULT_REFRESH_TOKEN)
                    ?.let(::sanitizeRawCredential)?.ifEmpty { null },
                buvid3 = resultData.getStringExtra(EXTRA_RESULT_BUVID3)
                    ?.let(::sanitizeRawCredential)?.ifEmpty { null },
                buvid4 = resultData.getStringExtra(EXTRA_RESULT_BUVID4)
                    ?.let(::sanitizeRawCredential)?.ifEmpty { null }
            )
            completeLogin(creds, rejectIfUnauthenticated = false).second
        }.onFailure { if (it is CancellationException) throw it }
    }

    suspend fun loginWithManualCookie(
        rawCookie: String,
        rawRefreshToken: String? = null
    ): Result<AuthAccountState.Authenticated> = withContext(Dispatchers.IO) {
        parseManualCookieInput(rawCookie, rawRefreshToken).mapCatching { parsed ->
            completeLogin(parsed, rejectIfUnauthenticated = true).second
        }.onFailure { if (it is CancellationException) throw it }
    }

    private suspend fun completeLogin(
        initial: BiliCredentials,
        rejectIfUnauthenticated: Boolean
    ): Pair<BiliCredentials, AuthAccountState.Authenticated> {
        val startEpoch = sessionEpoch.get()
        val withBuvid = if (initial.buvid3.isNullOrBlank() || initial.buvid4.isNullOrBlank()) {
            val (b3, b4) = fetchBuvidPair()
            initial.copy(
                buvid3 = initial.buvid3?.ifBlank { null } ?: b3,
                buvid4 = initial.buvid4?.ifBlank { null } ?: b4
            )
        } else {
            initial
        }

        requests.checkAllowed()
        val probed = probeNavOutcome(withBuvid)
        requests.checkAllowed()
        if (rejectIfUnauthenticated && probed is NavProbeOutcome.Unauthenticated) {
            throw IllegalArgumentException("B 站登录凭据无效或已过期，请重新登录。")
        }

        val verifiedAccount = (probed as? NavProbeOutcome.Authenticated)?.account
        require(verifiedAccount == null || verifiedAccount.mid == initial.midOrZero()) {
            "B 站返回的登录账号与凭据不一致，请重新登录。"
        }
        val candidate = if (verifiedAccount != null) {
            withBuvid.copy(
                uname = verifiedAccount.uname.ifBlank { withBuvid.uname },
                faceUrl = verifiedAccount.faceUrl ?: withBuvid.faceUrl
            )
        } else {
            withBuvid
        }

        val loginContext = currentCoroutineContext()
        val (saved, account) = synchronized(stateLock) {
            loginContext.ensureActive()
            if (sessionEpoch.get() != startEpoch) {
                error("登录状态已变更，请重试。")
            }
            sessionEpoch.incrementAndGet()
            requests.invalidateSession()
            loaded.set(true)
            val persisted = credentialStore.save(candidate)
            cachedCredentials.set(persisted)
            val nextAccount = AuthAccountState.Authenticated(
                mid = verifiedAccount?.mid?.takeIf { it > 0L } ?: persisted.midOrZero(),
                uname = persisted.uname?.takeIf { it.isNotBlank() } ?: "UID ${persisted.dedeUserId}",
                faceUrl = persisted.faceUrl
            )
            _accountState.value = nextAccount
            persisted to nextAccount
        }
        return saved to account
    }

    private fun fetchBuvidPair(): Pair<String?, String?> = runCatching {
        val request = biliRequest(FINGER_SPI_URL).build()
        secureClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@runCatching null to null
            val json = JSONObject(response.body?.string().orEmpty())
            if (json.optInt("code", -1) != 0) return@runCatching null to null
            val data = json.optJSONObject("data") ?: return@runCatching null to null
            val b3 = sanitizeRawCredential(data.optString("b_3")).ifEmpty { null }
            val b4 = sanitizeRawCredential(data.optString("b_4")).ifEmpty { null }
            b3 to b4
        }
    }.getOrDefault(null to null)

    private fun probeNavOutcome(creds: BiliCredentials): NavProbeOutcome {
        val request = biliRequest(NAV_URL)
            .header("Cookie", credentialStore.toCookieHeader(creds, forRefresh = false))
            .cacheControl(okhttp3.CacheControl.Builder().noStore().build())
            .build()
        val json = runCatching {
            secureClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                JSONObject(response.body?.string().orEmpty())
            }
        }.getOrNull() ?: return NavProbeOutcome.NetworkOrUnknown

        val code = json.optInt("code", -1)
        val data = json.optJSONObject("data")
        if (code == 0 && data?.optBoolean("isLogin", false) == true) {
            val mid = data.optLong("mid", creds.midOrZero())
            if (mid > 0L) {
                val uname = sanitizeRawCredential(data.optString("uname")).ifEmpty { "UID $mid" }
                val face = sanitizeRawCredential(data.optString("face")).ifEmpty { null }
                return NavProbeOutcome.Authenticated(
                    AuthAccountState.Authenticated(mid = mid, uname = uname, faceUrl = face)
                )
            }
        }
        if (code == -101 || (code == 0 && data != null && !data.optBoolean("isLogin", false))) {
            return NavProbeOutcome.Unauthenticated
        }
        return NavProbeOutcome.NetworkOrUnknown
    }

    suspend fun probeLiveAccount(): AuthAccountState = withContext(Dispatchers.IO) {
        ensureLoadedFromStore()
        val (epoch, creds) = synchronized(stateLock) {
            sessionEpoch.get() to cachedCredentials.get()
        }
        if (creds == null) {
            return@withContext _accountState.value
        }

        when (val outcome = probeNavOutcome(creds)) {
            is NavProbeOutcome.Authenticated -> {
                val updated = synchronized(stateLock) {
                    if (sessionEpoch.get() != epoch) return@synchronized null
                    credentialStore.updateProfile(outcome.account.uname, outcome.account.faceUrl)
                        ?.let { cachedCredentials.set(it) }
                    _accountState.value = outcome.account
                    outcome.account
                }
                return@withContext updated ?: _accountState.value
            }

            NavProbeOutcome.Unauthenticated -> {
                if (!creds.refreshToken.isNullOrBlank()) {
                    val refreshed = ensureSessionFresh(force = true)
                    if (requests.paused) return@withContext _accountState.value
                    if (refreshed is SessionRefreshResult.Refreshed) {
                        if (sessionEpoch.get() != epoch) return@withContext _accountState.value
                        when (val retried = probeNavOutcome(refreshed.credentials)) {
                            is NavProbeOutcome.Authenticated -> {
                                val updated = synchronized(stateLock) {
                                    if (sessionEpoch.get() != epoch) return@synchronized null
                                    credentialStore.updateProfile(retried.account.uname, retried.account.faceUrl)
                                        ?.let { cachedCredentials.set(it) }
                                    _accountState.value = retried.account
                                    retried.account
                                }
                                return@withContext updated ?: _accountState.value
                            }

                            NavProbeOutcome.NetworkOrUnknown -> {
                                return@withContext synchronized(stateLock) {
                                    if (sessionEpoch.get() != epoch) return@synchronized _accountState.value
                                    buildInitialAccountState(refreshed.credentials).also { _accountState.value = it }
                                }
                            }

                            NavProbeOutcome.Unauthenticated -> Unit
                        }
                    }
                }

                val cleared = synchronized(stateLock) {
                    if (sessionEpoch.get() != epoch) return@synchronized false
                    sessionEpoch.incrementAndGet()
                    requests.invalidateSession()
                    credentialStore.clear()
                    cachedCredentials.set(null)
                    _accountState.value = AuthAccountState.Anonymous
                    true
                }
                return@withContext if (cleared) AuthAccountState.Anonymous else _accountState.value
            }

            NavProbeOutcome.NetworkOrUnknown -> {
                return@withContext synchronized(stateLock) {
                    if (sessionEpoch.get() != epoch) return@synchronized _accountState.value
                    buildInitialAccountState(creds).also { _accountState.value = it }
                }
            }
        }
    }

    suspend fun ensureSessionFresh(
        force: Boolean = false
    ): SessionRefreshResult = refreshMutex.withLock {
        withContext(Dispatchers.IO) {
            ensureLoadedFromStore()
            val (epoch, creds) = synchronized(stateLock) {
                sessionEpoch.get() to cachedCredentials.get()
            }
            if (creds == null) {
                return@withContext SessionRefreshResult.NotNeeded
            }
            val refreshToken = creds.refreshToken?.takeIf { it.isNotBlank() }
                ?: return@withContext SessionRefreshResult.NoRefreshToken
            val now = clockMs()
            val lastAttempt = lastRefreshAttempt?.takeIf { it.first == epoch }?.second
            val recentlyChecked = creds.lastRefreshCheckMs > 0L &&
                now - creds.lastRefreshCheckMs in 0 until REFRESH_CHECK_INTERVAL_MS
            val recentlyAttempted = lastAttempt != null && now - lastAttempt in 0 until 60_000L
            if (!force && (recentlyChecked || recentlyAttempted)) {
                return@withContext SessionRefreshResult.SkippedThrottled
            }

            lastRefreshAttempt = epoch to now
            runCatching {
                val cookieHeader = credentialStore.toCookieHeader(creds, forRefresh = true)
                val infoUrl = "$COOKIE_INFO_URL?csrf=${URLEncoder.encode(creds.biliJct, "UTF-8")}"
                val infoReq = biliRequest(infoUrl)
                    .header("Cookie", cookieHeader)
                    .build()
                val (needsRefresh, serverTimestamp) = secureClient.executeCancellable(infoReq).use { resp ->
                    if (!resp.isSuccessful) error("检查 Cookie 状态失败，HTTP ${resp.code}")
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val code = json.optInt("code", -1)
                    if (code != 0) error(json.optString("message").ifBlank { "检查 Cookie 状态失败（$code）" })
                    val data = json.getJSONObject("data")
                    data.optBoolean("refresh", false) to data.optLong("timestamp", now)
                }

                val stillActiveAfterInfo = synchronized(stateLock) {
                    if (sessionEpoch.get() != epoch) {
                        false
                    } else {
                        credentialStore.updateLastRefreshCheck(now)?.let { cachedCredentials.set(it) }
                        true
                    }
                }
                if (!stillActiveAfterInfo || !needsRefresh) {
                    return@runCatching SessionRefreshResult.NotNeeded
                }

                val correspondPath = computeCorrespondPath(serverTimestamp)
                val correspondReq = biliRequest("$CORRESPOND_BASE_URL$correspondPath", includeOrigin = false)
                    .header("Cookie", cookieHeader)
                    .build()
                val refreshCsrf = secureClient.executeCancellable(correspondReq).use { resp ->
                    if (!resp.isSuccessful) error("获取 refresh_csrf 失败，HTTP ${resp.code}")
                    extractRefreshCsrf(resp.body?.string().orEmpty())
                        ?: error("未能解析 refresh_csrf 令牌。")
                }
                if (sessionEpoch.get() != epoch) {
                    return@runCatching SessionRefreshResult.NotNeeded
                }

                val refreshBody = FormBody.Builder()
                    .add("csrf", creds.biliJct)
                    .add("refresh_csrf", refreshCsrf)
                    .add("source", "main_web")
                    .add("refresh_token", refreshToken)
                    .build()
                val refreshReq = biliRequest(COOKIE_REFRESH_URL)
                    .header("Cookie", cookieHeader)
                    .post(refreshBody)
                    .build()
                val rotated = secureClient.executeCancellable(refreshReq).use { resp ->
                    if (!resp.isSuccessful) error("刷新登录 Cookie 失败，HTTP ${resp.code}")
                    val setCookies = parseSetCookieHeaders(resp.headers("Set-Cookie"))
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val code = json.optInt("code", -1)
                    if (code != 0) error(json.optString("message").ifBlank { "刷新登录 Cookie 失败（$code）" })
                    val data = json.getJSONObject("data")
                    val nextSessdata = setCookies["SESSDATA"]?.takeIf { it.isNotBlank() }
                        ?: error("刷新响应未返回新的 SESSDATA。")
                    val nextBiliJct = setCookies["bili_jct"]?.takeIf { it.isNotBlank() }
                        ?: error("刷新响应未返回新的 bili_jct。")
                    val nextRefreshToken = sanitizeRawCredential(data.optString("refresh_token"))
                        .ifEmpty { refreshToken }
                    creds.copy(
                        sessdata = nextSessdata,
                        biliJct = nextBiliJct,
                        dedeUserId = setCookies["DedeUserID"]?.ifBlank { null } ?: creds.dedeUserId,
                        dedeUserIdCkMd5 = setCookies["DedeUserID__ckMd5"]?.ifBlank { null } ?: creds.dedeUserIdCkMd5,
                        buvid3 = setCookies["buvid3"]?.ifBlank { null } ?: creds.buvid3,
                        buvid4 = setCookies["buvid4"]?.ifBlank { null } ?: creds.buvid4,
                        refreshToken = nextRefreshToken,
                        lastRefreshCheckMs = now
                    )
                }
                if (sessionEpoch.get() != epoch) {
                    return@runCatching SessionRefreshResult.NotNeeded
                }

                val confirmBody = FormBody.Builder()
                    .add("csrf", rotated.biliJct)
                    .add("refresh_token", refreshToken)
                    .build()
                val confirmReq = biliRequest(CONFIRM_REFRESH_URL)
                    .header("Cookie", credentialStore.toCookieHeader(rotated, forRefresh = true))
                    .post(confirmBody)
                    .build()
                secureClient.executeCancellable(confirmReq).use { resp ->
                    if (!resp.isSuccessful) error("确认刷新登录态失败，HTTP ${resp.code}")
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val code = json.optInt("code", -1)
                    if (code != 0) error(json.optString("message").ifBlank { "确认刷新登录态失败（$code）" })
                }

                val saved = synchronized(stateLock) {
                    if (sessionEpoch.get() != epoch) {
                        null
                    } else {
                        requests.invalidateSession()
                        credentialStore.save(rotated).also { cachedCredentials.set(it) }
                    }
                } ?: return@runCatching SessionRefreshResult.NotNeeded
                SessionRefreshResult.Refreshed(saved)
            }.getOrElse { error ->
                if (error is CancellationException) throw error
                if (sessionEpoch.get() != epoch) return@getOrElse SessionRefreshResult.NotNeeded
                SessionRefreshResult.Failed(error.message?.takeIf { it.isNotBlank() } ?: "自动续期失败。")
            }
        }
    }

    fun logout(
        launchClearAuthProcess: (() -> Unit)? = null
    ) {
        synchronized(stateLock) {
            sessionEpoch.incrementAndGet()
            requests.invalidateSession()
            loaded.set(true)
            credentialStore.clear()
            cachedCredentials.set(null)
            _accountState.value = AuthAccountState.Anonymous
        }
        if (launchClearAuthProcess != null) {
            launchClearAuthProcess()
        } else {
            runCatching {
                appContext.startActivity(
                    clearAuthWebDataIntent(appContext).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            }
        }
    }

    private suspend fun OkHttpClient.executeCancellable(request: Request): Response =
        suspendCancellableCoroutine { cont ->
            val call = newCall(request)
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    if (cont.isActive) {
                        cont.resume(response)
                    } else {
                        response.close()
                    }
                }
            })
        }
}
