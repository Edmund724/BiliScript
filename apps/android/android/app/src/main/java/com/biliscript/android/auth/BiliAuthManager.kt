package com.biliscript.android.auth

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.biliscript.android.EXTRA_RESULT_BILI_JCT
import com.biliscript.android.EXTRA_RESULT_BUVID3
import com.biliscript.android.EXTRA_RESULT_BUVID4
import com.biliscript.android.EXTRA_RESULT_DEDE_USER_ID
import com.biliscript.android.EXTRA_RESULT_DEDE_USER_ID_CK_MD5
import com.biliscript.android.EXTRA_RESULT_REFRESH_TOKEN
import com.biliscript.android.EXTRA_RESULT_SESSDATA
import com.biliscript.android.clearAuthWebDataIntent
import com.biliscript.android.model.AuthAccountState
import com.biliscript.android.store.ReaderStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URLEncoder
import java.security.KeyFactory
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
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

private val BILI_CLIENT_PACKAGES = listOf(
    "tv.danmaku.bili",
    "com.bilibili.app.in",
    "tv.danmaku.bilibilihd"
)

private const val REFRESH_CHECK_INTERVAL_MS = 12L * 60 * 60 * 1000
private const val QR_GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
private const val QR_POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
private const val COOKIE_INFO_URL = "https://passport.bilibili.com/x/passport-login/web/cookie/info"
private const val CORRESPOND_BASE_URL = "https://www.bilibili.com/correspond/1/"
private const val COOKIE_REFRESH_URL = "https://passport.bilibili.com/x/passport-login/web/cookie/refresh"
private const val CONFIRM_REFRESH_URL = "https://passport.bilibili.com/x/passport-login/web/confirm/refresh"
private const val FINGER_SPI_URL = "https://api.bilibili.com/x/frontend/finger/spi"
private const val NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
private val REFRESH_CSRF_REGEX = Regex("""<div\s+id=["']1-name["'][^>]*>([^<]+)</div>""")

internal data class QrGenerateResult(
    val url: String,
    val qrcodeKey: String
)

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

internal fun buildBiliQrDeepLink(qrUrl: String): Uri =
    Uri.parse("bilibili://browser?url=${URLEncoder.encode(qrUrl, "UTF-8")}")

internal fun isSafeOfficialHttpsUrl(raw: String?): Boolean {
    if (raw.isNullOrBlank()) return false
    val uri = runCatching { Uri.parse(raw.trim()) }.getOrNull() ?: return false
    if (uri.scheme != "https") return false
    val host = uri.host?.lowercase().orEmpty()
    return host == "bilibili.com" || host.endsWith(".bilibili.com") ||
        host == "biligame.com" || host.endsWith(".biligame.com")
}

internal fun launchBiliAppConfirm(context: Context, qrUrl: String): Boolean {
    val deepLink = buildBiliQrDeepLink(qrUrl)
    for (pkg in BILI_CLIENT_PACKAGES) {
        val intent = Intent(Intent.ACTION_VIEW, deepLink)
            .setPackage(pkg)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(context.packageManager) == null) continue
        try {
            context.startActivity(intent)
            return true
        } catch (_: ActivityNotFoundException) {
            continue
        } catch (_: SecurityException) {
            continue
        }
    }
    return false
}

internal fun launchBiliAppScanner(context: Context): Boolean {
    val scanUri = Uri.parse("bilibili://qrcode")
    for (pkg in BILI_CLIENT_PACKAGES) {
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
    private val client: OkHttpClient = OkHttpClient(),
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val onAccountStateChanged: ((AuthAccountState) -> Unit)? = null
) {
    internal val appContext: Context = context.applicationContext
    private val refreshMutex = Mutex()
    private val cachedCredentials = AtomicReference<BiliCredentials?>(credentialStore.read())
    private val _accountState = MutableStateFlow(buildInitialAccountState(cachedCredentials.get()))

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

    private fun publishState(state: AuthAccountState, store: ReaderStore? = null) {
        _accountState.value = state
        onAccountStateChanged?.invoke(state)
        store?.updateAccountState(state)
    }

    fun syncCachedStateToStore(store: ReaderStore) {
        store.updateAccountState(_accountState.value)
    }

    fun currentAuthCookies(): Map<String, String> =
        credentialStore.toCookieMap(cachedCredentials.get())

    fun hasStoredSession(): Boolean = cachedCredentials.get() != null

    suspend fun generateQrCode(): Result<QrGenerateResult> = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder()
                .url(QR_GENERATE_URL)
                .header("Referer", "https://www.bilibili.com/")
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) error("二维码获取失败，HTTP ${response.code}")
                val json = JSONObject(response.body?.string().orEmpty())
                val code = json.optInt("code", -1)
                if (code != 0) error(json.optString("message").ifBlank { "二维码获取失败（$code）" })
                val data = json.getJSONObject("data")
                val url = data.optString("url").trim()
                val key = data.optString("qrcode_key").trim()
                require(url.isNotEmpty() && key.isNotEmpty()) { "B 站未返回有效的二维码登录地址。" }
                QrGenerateResult(url = url, qrcodeKey = key)
            }
        }
    }

    suspend fun pollQrCode(
        qrcodeKey: String,
        store: ReaderStore? = null
    ): QrPollResult = withContext(Dispatchers.IO) {
        runCatching {
            val pollUrl = "$QR_POLL_URL?qrcode_key=${URLEncoder.encode(qrcodeKey, "UTF-8")}"
            val request = Request.Builder()
                .url(pollUrl)
                .header("Referer", "https://www.bilibili.com/")
                .build()
            client.newCall(request).execute().use { response ->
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
                        val extracted = extractCredentialsFromResponse(setCookies, callbackUrl, refreshToken)
                        if (extracted == null) {
                            val looksLikeRisk = callbackUrl != null && (
                                callbackUrl.contains("risk", ignoreCase = true) ||
                                    callbackUrl.contains("verify", ignoreCase = true) ||
                                    callbackUrl.contains("security", ignoreCase = true)
                                )
                            if (looksLikeRisk) {
                                return@runCatching QrPollResult.RiskVerificationRequired(
                                    verifyUrl = callbackUrl?.takeIf(::isSafeOfficialHttpsUrl),
                                    message = "当前登录需完成 B 站二次安全验证，请按提示完成验证或改用官方网页登录。"
                                )
                            }
                            return@runCatching QrPollResult.Failed("扫码已确认，但未收到完整的登录凭据，请刷新二维码或改用官方网页登录。")
                        }
                        val (saved, account) = completeLoginLocked(extracted, store)
                        QrPollResult.Authenticated(saved, account)
                    }
                    else -> QrPollResult.Failed(
                        data.optString("message").ifBlank { "扫码登录失败（$pollCode），请重试。" }
                    )
                }
            }
        }.getOrElse { error ->
            QrPollResult.Failed(error.message?.takeIf { it.isNotBlank() } ?: "网络异常，无法查询扫码状态。")
        }
    }

    suspend fun completeWebViewLogin(
        resultData: Intent,
        store: ReaderStore? = null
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
            completeLoginLocked(creds, store).second
        }
    }

    suspend fun loginWithManualCookie(
        rawCookie: String,
        rawRefreshToken: String? = null,
        store: ReaderStore? = null
    ): Result<AuthAccountState.Authenticated> = withContext(Dispatchers.IO) {
        parseManualCookieInput(rawCookie, rawRefreshToken).mapCatching { parsed ->
            completeLoginLocked(parsed, store).second
        }
    }

    private fun completeLoginLocked(
        initial: BiliCredentials,
        store: ReaderStore?
    ): Pair<BiliCredentials, AuthAccountState.Authenticated> {
        val withBuvid = if (initial.buvid3.isNullOrBlank() || initial.buvid4.isNullOrBlank()) {
            val (b3, b4) = fetchBuvidPair()
            initial.copy(
                buvid3 = initial.buvid3?.ifBlank { null } ?: b3,
                buvid4 = initial.buvid4?.ifBlank { null } ?: b4
            )
        } else {
            initial
        }
        val persisted = credentialStore.save(withBuvid)
        cachedCredentials.set(persisted)

        val probed = probeNavProfile(persisted)
        val finalCreds = if (probed != null) {
            credentialStore.save(
                persisted.copy(
                    uname = probed.uname.ifBlank { persisted.uname },
                    faceUrl = probed.faceUrl ?: persisted.faceUrl
                )
            ).also { cachedCredentials.set(it) }
        } else {
            persisted
        }

        val account = AuthAccountState.Authenticated(
            mid = probed?.mid?.takeIf { it > 0L } ?: finalCreds.midOrZero(),
            uname = finalCreds.uname?.takeIf { it.isNotBlank() } ?: "UID ${finalCreds.dedeUserId}",
            faceUrl = finalCreds.faceUrl
        )
        publishState(account, store)
        return finalCreds to account
    }

    private fun fetchBuvidPair(): Pair<String?, String?> = runCatching {
        val request = Request.Builder()
            .url(FINGER_SPI_URL)
            .header("Referer", "https://www.bilibili.com/")
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@runCatching null to null
            val json = JSONObject(response.body?.string().orEmpty())
            if (json.optInt("code", -1) != 0) return@runCatching null to null
            val data = json.optJSONObject("data") ?: return@runCatching null to null
            val b3 = sanitizeRawCredential(data.optString("b_3")).ifEmpty { null }
            val b4 = sanitizeRawCredential(data.optString("b_4")).ifEmpty { null }
            b3 to b4
        }
    }.getOrDefault(null to null)

    private fun probeNavProfile(creds: BiliCredentials): AuthAccountState.Authenticated? = runCatching {
        val request = Request.Builder()
            .url(NAV_URL)
            .header("Referer", "https://www.bilibili.com/")
            .header("Cookie", credentialStore.toCookieHeader(creds))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return@runCatching null
            val json = JSONObject(response.body?.string().orEmpty())
            if (json.optInt("code", -1) != 0) return@runCatching null
            val data = json.optJSONObject("data") ?: return@runCatching null
            if (!data.optBoolean("isLogin", false)) return@runCatching null
            val mid = data.optLong("mid", 0L)
            if (mid <= 0L) return@runCatching null
            val uname = sanitizeRawCredential(data.optString("uname")).ifEmpty { "UID $mid" }
            val face = sanitizeRawCredential(data.optString("face")).ifEmpty { null }
            AuthAccountState.Authenticated(mid = mid, uname = uname, faceUrl = face)
        }
    }.getOrNull()

    suspend fun probeLiveAccount(store: ReaderStore? = null): AuthAccountState = withContext(Dispatchers.IO) {
        val creds = cachedCredentials.get() ?: credentialStore.read()?.also { cachedCredentials.set(it) }
        if (creds == null) {
            publishState(AuthAccountState.Anonymous, store)
            return@withContext AuthAccountState.Anonymous
        }
        val request = Request.Builder()
            .url(NAV_URL)
            .header("Referer", "https://www.bilibili.com/")
            .header("Cookie", credentialStore.toCookieHeader(creds))
            .build()
        val outcome = runCatching {
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                JSONObject(response.body?.string().orEmpty())
            }
        }.getOrNull()

        if (outcome == null) {
            val fallback = buildInitialAccountState(creds)
            publishState(fallback, store)
            return@withContext fallback
        }

        val code = outcome.optInt("code", -1)
        val data = outcome.optJSONObject("data")
        if (code == 0 && data?.optBoolean("isLogin", false) == true) {
            val mid = data.optLong("mid", creds.midOrZero())
            val uname = sanitizeRawCredential(data.optString("uname")).ifEmpty { "UID $mid" }
            val face = sanitizeRawCredential(data.optString("face")).ifEmpty { null }
            credentialStore.updateProfile(uname, face)?.let { cachedCredentials.set(it) }
            val authenticated = AuthAccountState.Authenticated(mid = mid, uname = uname, faceUrl = face)
            publishState(authenticated, store)
            return@withContext authenticated
        }

        if (code == -101 && !creds.refreshToken.isNullOrBlank()) {
            val refreshed = ensureSessionFresh(force = true, store = store)
            if (refreshed is SessionRefreshResult.Refreshed) {
                val retried = probeNavProfile(refreshed.credentials)
                if (retried != null) {
                    credentialStore.updateProfile(retried.uname, retried.faceUrl)?.let { cachedCredentials.set(it) }
                    publishState(retried, store)
                    return@withContext retried
                }
            }
        }

        if (code == -101) {
            credentialStore.clear()
            cachedCredentials.set(null)
            publishState(AuthAccountState.Anonymous, store)
            return@withContext AuthAccountState.Anonymous
        }

        val fallback = buildInitialAccountState(creds)
        publishState(fallback, store)
        fallback
    }

    suspend fun ensureSessionFresh(
        force: Boolean = false,
        store: ReaderStore? = null
    ): SessionRefreshResult = refreshMutex.withLock {
        withContext(Dispatchers.IO) {
            val creds = cachedCredentials.get() ?: credentialStore.read()?.also { cachedCredentials.set(it) }
                ?: return@withContext SessionRefreshResult.NotNeeded
            val refreshToken = creds.refreshToken?.takeIf { it.isNotBlank() }
                ?: return@withContext SessionRefreshResult.NoRefreshToken
            val now = clockMs()
            if (!force && creds.lastRefreshCheckMs > 0L && (now - creds.lastRefreshCheckMs) < REFRESH_CHECK_INTERVAL_MS) {
                return@withContext SessionRefreshResult.SkippedThrottled
            }

            runCatching {
                val cookieHeader = credentialStore.toCookieHeader(creds)
                val infoUrl = "$COOKIE_INFO_URL?csrf=${URLEncoder.encode(creds.biliJct, "UTF-8")}"
                val infoReq = Request.Builder()
                    .url(infoUrl)
                    .header("Referer", "https://www.bilibili.com/")
                    .header("Cookie", cookieHeader)
                    .build()
                val (needsRefresh, serverTimestamp) = client.newCall(infoReq).execute().use { resp ->
                    if (!resp.isSuccessful) error("检查 Cookie 状态失败，HTTP ${resp.code}")
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val code = json.optInt("code", -1)
                    if (code != 0) error(json.optString("message").ifBlank { "检查 Cookie 状态失败（$code）" })
                    val data = json.getJSONObject("data")
                    data.optBoolean("refresh", false) to data.optLong("timestamp", now)
                }

                credentialStore.updateLastRefreshCheck(now)?.let { cachedCredentials.set(it) }
                if (!needsRefresh) {
                    return@runCatching SessionRefreshResult.NotNeeded
                }

                val correspondPath = computeCorrespondPath(serverTimestamp)
                val correspondReq = Request.Builder()
                    .url("$CORRESPOND_BASE_URL$correspondPath")
                    .header("Referer", "https://www.bilibili.com/")
                    .header("Cookie", cookieHeader)
                    .build()
                val refreshCsrf = client.newCall(correspondReq).execute().use { resp ->
                    if (!resp.isSuccessful) error("获取 refresh_csrf 失败，HTTP ${resp.code}")
                    extractRefreshCsrf(resp.body?.string().orEmpty())
                        ?: error("未能解析 refresh_csrf 令牌。")
                }

                val refreshBody = FormBody.Builder()
                    .add("csrf", creds.biliJct)
                    .add("refresh_csrf", refreshCsrf)
                    .add("source", "main_web")
                    .add("refresh_token", refreshToken)
                    .build()
                val refreshReq = Request.Builder()
                    .url(COOKIE_REFRESH_URL)
                    .header("Referer", "https://www.bilibili.com/")
                    .header("Cookie", cookieHeader)
                    .post(refreshBody)
                    .build()
                val rotated = client.newCall(refreshReq).execute().use { resp ->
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

                val confirmBody = FormBody.Builder()
                    .add("csrf", rotated.biliJct)
                    .add("refresh_token", refreshToken)
                    .build()
                val confirmReq = Request.Builder()
                    .url(CONFIRM_REFRESH_URL)
                    .header("Referer", "https://www.bilibili.com/")
                    .header("Cookie", credentialStore.toCookieHeader(rotated))
                    .post(confirmBody)
                    .build()
                client.newCall(confirmReq).execute().use { resp ->
                    if (!resp.isSuccessful) error("确认刷新登录态失败，HTTP ${resp.code}")
                    val json = JSONObject(resp.body?.string().orEmpty())
                    val code = json.optInt("code", -1)
                    if (code != 0) error(json.optString("message").ifBlank { "确认刷新登录态失败（$code）" })
                }

                val saved = credentialStore.save(rotated)
                cachedCredentials.set(saved)
                if (store != null) {
                    val currentState = _accountState.value
                    if (currentState is AuthAccountState.Authenticated) {
                        store.updateAccountState(currentState)
                    }
                }
                SessionRefreshResult.Refreshed(saved)
            }.getOrElse { error ->
                SessionRefreshResult.Failed(error.message?.takeIf { it.isNotBlank() } ?: "自动续期失败。")
            }
        }
    }

    fun logout(
        store: ReaderStore? = null,
        launchClearAuthProcess: (() -> Unit)? = null
    ) {
        credentialStore.clear()
        cachedCredentials.set(null)
        publishState(AuthAccountState.Anonymous, store)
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
}
