package com.biliscript.android

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.ForcedSize
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.auth.BiliCredentialStore
import com.biliscript.android.auth.BiliCredentials
import com.biliscript.android.auth.QrGenerateResult
import com.biliscript.android.auth.QrPollResult
import com.biliscript.android.auth.SessionRefreshResult
import com.biliscript.android.auth.buildBiliQrDeepLink
import com.biliscript.android.auth.computeCorrespondPath
import com.biliscript.android.auth.extractCredentialsFromResponse
import com.biliscript.android.auth.generateQrBitmap
import com.biliscript.android.auth.isSafeOfficialHttpsUrl
import com.biliscript.android.auth.parseEncodedQueryParams
import com.biliscript.android.auth.parseManualCookieInput
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.PersonalFolderItem
import com.biliscript.android.model.PersonalLibraryItem
import com.biliscript.android.model.PersonalLibraryPage
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.auth.AccountStatusCardContent
import com.biliscript.android.ui.auth.BiliAuthLoginContent
import com.biliscript.mobile.me.QrLoginUiState
import com.biliscript.android.model.WatchHistoryItem
import com.biliscript.android.ui.home.BiliCoverImageLoader
import com.biliscript.mobile.me.FavoritesContent
import com.biliscript.mobile.me.WatchHistoryContent
import com.biliscript.mobile.me.WatchLaterContent
import com.biliscript.android.ui.theme.BiliScriptTheme
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.net.Proxy
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.spec.MGF1ParameterSpec
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

@RunWith(AndroidJUnit4::class)
class BiliAuthTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val databases = mutableListOf<String>()

    private fun newDatabase(): String = "auth-test-${UUID.randomUUID()}.db".also { databases += it }

    @After
    fun cleanup() {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        for (db in databases) {
            context.deleteDatabase(db)
            if (keyStore.containsAlias(db)) keyStore.deleteEntry(db)
        }
        databases.clear()
    }

    private fun scriptedClient(handler: (Request) -> Response): OkHttpClient =
        OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY)
            .addInterceptor { chain -> handler(chain.request()) }
            .build()

    @Test
    fun keystorePreservesPercent2CAndIsolatesCredentialsFromSettingsExport() = runBlocking {
        val db = newDatabase()
        val sessdataWithPercent2C = "123456%2C1799999999%2Cabcdef*11"

        val queryParams = parseEncodedQueryParams(
            "https://passport.biligame.com/x/passport-login/web/crossDomain" +
                "?DedeUserID=42001&SESSDATA=$sessdataWithPercent2C&bili_jct=jct_token_1&DedeUserID__ckMd5=md5abc"
        )
        assertEquals(sessdataWithPercent2C, queryParams["SESSDATA"])

        val fromQueryOnly = extractCredentialsFromResponse(
            setCookieHeaders = emptyList(),
            callbackUrl = "https://passport.biligame.com/x/passport-login/web/crossDomain" +
                "?DedeUserID=42001&SESSDATA=$sessdataWithPercent2C&bili_jct=jct_token_1",
            refreshToken = "rt_123"
        )
        assertNotNull(fromQueryOnly)
        assertEquals(sessdataWithPercent2C, fromQueryOnly!!.sessdata)
        assertEquals("rt_123", fromQueryOnly.refreshToken)

        val fromSetCookie = extractCredentialsFromResponse(
            setCookieHeaders = listOf(
                "SESSDATA=$sessdataWithPercent2C; Domain=.bilibili.com; Path=/; HttpOnly; Secure",
                "bili_jct=jct_from_header; Domain=.bilibili.com; Path=/",
                "DedeUserID=42001; Domain=.bilibili.com; Path=/"
            ),
            callbackUrl = "https://passport.biligame.com/x/passport-login/web/crossDomain?SESSDATA=fallback"
        )
        assertNotNull(fromSetCookie)
        assertEquals(sessdataWithPercent2C, fromSetCookie!!.sessdata)
        assertEquals("jct_from_header", fromSetCookie.biliJct)

        NativeStorage(context, db).use { storage ->
            val credStore = BiliCredentialStore(storage)
            credStore.save(
                BiliCredentials(
                    sessdata = sessdataWithPercent2C,
                    biliJct = "jct_token_1",
                    dedeUserId = "42001",
                    dedeUserIdCkMd5 = "md5abc",
                    refreshToken = "refresh_tok_secret",
                    buvid3 = "buvid3_val",
                    buvid4 = "buvid4_val",
                    uname = "测试账号"
                )
            )
        }

        // Database file on disk must be Keystore-encrypted and never contain plaintext SESSDATA.
        val rawDbBytes = context.getDatabasePath(db).readBytes().decodeToString()
        assertFalse(rawDbBytes.contains(sessdataWithPercent2C))
        assertFalse(rawDbBytes.contains("refresh_tok_secret"))

        // Reopen storage and verify lossless %2C recovery + strict isolation from exportSettings.
        val host = ReaderHost(context, NativeStorage(context, db))
        try {
            val reopened = BiliCredentialStore(NativeStorage(context, db))
            val loaded = reopened.read()
            assertNotNull(loaded)
            assertEquals(sessdataWithPercent2C, loaded!!.sessdata)
            assertEquals("refresh_tok_secret", loaded.refreshToken)

            val exported = host.dispatch("exportSettings", JSONArray())
            assertFalse(exported.contains(sessdataWithPercent2C))
            assertFalse(exported.contains("jct_token_1"))
            assertFalse(exported.contains("refresh_tok_secret"))
        } finally {
            host.close()
        }
    }

    @Test
    fun manualCookieSanitizationStripsControlCharsAndPreservesPercent2C() {
        val raw = "Cookie: SESSDATA=abc%2C123%2Cxyz\r\n; bili_jct=csrf\u0000token\u001F; DedeUserID=9001; buvid3=b3val"
        val parsed = parseManualCookieInput(raw, "  \nac_refresh_99\r\n ").getOrThrow()
        assertEquals("abc%2C123%2Cxyz", parsed.sessdata)
        assertEquals("csrftoken", parsed.biliJct)
        assertEquals("9001", parsed.dedeUserId)
        assertEquals("b3val", parsed.buvid3)
        assertEquals("ac_refresh_99", parsed.refreshToken)

        val missing = parseManualCookieInput("SESSDATA=abc%2Cdef")
        assertTrue(missing.isFailure)
        val message = missing.exceptionOrNull()?.message.orEmpty()
        assertTrue(message.contains("bili_jct"))
        assertTrue(message.contains("DedeUserID"))
    }

    @Test
    fun qrPollHandlesRiskVerificationStatus2AndSuccessfulLogin() = runBlocking {
        val db = newDatabase()
        val verifyUrl = "https://passport.bilibili.com/h5-app/passport/risk?token=verify123"
        val sessdata = "qr%2Csess%2Cdata"
        var pollMode = "risk"

        val client = scriptedClient { req ->
            assertEquals(BILI_USER_AGENT, req.header("User-Agent"))
            assertEquals(BILI_REFERER, req.header("Referer"))
            assertEquals(BILI_ORIGIN, req.header("Origin"))
            when (req.url.encodedPath) {
                "/x/passport-login/web/qrcode/poll" -> when (pollMode) {
                    "risk" -> req.reply(
                        200,
                        """{"code":0,"data":{"status":2,"code":0,"url":"$verifyUrl","message":"risk"}}""".toByteArray()
                    )
                    else -> req.reply(
                        200,
                        """{"code":0,"data":{"code":0,"refresh_token":"qr_refresh_1","url":"https://passport.biligame.com/x/passport-login/web/crossDomain?DedeUserID=7788&SESSDATA=$sessdata&bili_jct=qr_jct"}}""".toByteArray(),
                        "Set-Cookie", "SESSDATA=$sessdata; Domain=.bilibili.com; Path=/",
                        "Set-Cookie", "bili_jct=qr_jct; Domain=.bilibili.com; Path=/",
                        "Set-Cookie", "DedeUserID=7788; Domain=.bilibili.com; Path=/"
                    )
                }
                "/x/frontend/finger/spi" -> req.reply(
                    200,
                    """{"code":0,"data":{"b_3":"auto_b3","b_4":"auto_b4"}}""".toByteArray()
                )
                "/x/web-interface/nav" -> req.reply(
                    200,
                    """{"code":0,"data":{"isLogin":true,"mid":7788,"uname":"扫码用户","face":"https://i0.hdslb.com/face.png"}}""".toByteArray()
                )
                else -> req.reply(404)
            }
        }

        NativeStorage(context, db).use { storage ->
            val credStore = BiliCredentialStore(storage)
            val manager = BiliAuthManager(context, credStore, client)

            val risk = manager.pollQrCode("key-1")
            assertTrue(risk is QrPollResult.RiskVerificationRequired)
            assertEquals(verifyUrl, (risk as QrPollResult.RiskVerificationRequired).verifyUrl)
            assertNull(credStore.read())

            pollMode = "ok"
            assertTrue(manager.pollQrCode("key-2") is QrPollResult.RiskVerificationRequired)
            manager.requests.resume()
            val ok = manager.pollQrCode("key-2")
            assertTrue(ok is QrPollResult.Authenticated)
            val auth = ok as QrPollResult.Authenticated
            assertEquals(sessdata, auth.credentials.sessdata)
            assertEquals("qr_refresh_1", auth.credentials.refreshToken)
            assertEquals("auto_b3", auth.credentials.buvid3)
            assertEquals("auto_b4", auth.credentials.buvid4)
            assertEquals("扫码用户", auth.account.uname)
            assertEquals("https://i0.hdslb.com/face.png", auth.account.faceUrl)
            assertEquals(7788L, auth.account.mid)
            assertEquals(sessdata, credStore.read()?.sessdata)
        }
    }

    @Test
    fun webViewLoginRejectsExplicitlyUnauthenticatedCredentials() = runBlocking {
        val db = newDatabase()
        var navResponse = """{"code":-101,"message":"not logged in","data":{"isLogin":false}}"""
        val client = scriptedClient { req ->
            when (req.url.encodedPath) {
                "/x/frontend/finger/spi" -> req.reply(
                    200,
                    """{"code":0,"data":{"b_3":"web_b3","b_4":"web_b4"}}""".toByteArray()
                )
                "/x/web-interface/nav" -> req.reply(200, navResponse.toByteArray())
                else -> req.reply(404)
            }
        }
        NativeStorage(context, db).use { storage ->
            val credStore = BiliCredentialStore(storage)
            val manager = BiliAuthManager(context, credStore, client)
            val data = Intent()
                .putExtra(EXTRA_RESULT_SESSDATA, "web%2Csess")
                .putExtra(EXTRA_RESULT_BILI_JCT, "web_jct")
                .putExtra(EXTRA_RESULT_DEDE_USER_ID, "1001")

            val rejected = manager.completeWebViewLogin(data)
            assertTrue(rejected.isFailure)
            assertTrue(rejected.exceptionOrNull() is IllegalArgumentException)
            assertNull(credStore.read())
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)

            navResponse = """{"code":0,"data":{"isLogin":true,"mid":1001,"uname":"web_user","face":"https://i0.hdslb.com/f.png"}}"""
            val accepted = manager.completeWebViewLogin(data)
            assertTrue(accepted.isSuccess)
            assertEquals("web_user", accepted.getOrThrow().uname)
            assertEquals("web%2Csess", credStore.read()?.sessdata)
            assertEquals("web_b3", credStore.read()?.buvid3)
        }
    }

    @Test
    fun accountCardShowsAvatarAndFallsBackToInitialWhenProfileChanges() {
        val url = "https://i0.hdslb.com/bfs/face/${UUID.randomUUID()}.png"
        val png = ByteArrayOutputStream().use { output ->
            Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, output)
            output.toByteArray()
        }
        val client = scriptedClient { request ->
            assertEquals(url, request.url.toString())
            request.reply(200, png, "Content-Type", "image/png")
        }
        var account by mutableStateOf(AuthAccountState.Authenticated(42L, "小明", url))
        try {
            assertNotNull(runBlocking { BiliCoverImageLoader.load(context, url, client) })
            composeRule.setContent {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME) {
                    AccountStatusCardContent(account, compact = true, onOpenAuthLogin = {}, onRequestLogout = {})
                }
            }
            composeRule.onNodeWithTag("account_avatar").assertIsDisplayed()
            composeRule.onNodeWithText("已登录").assertDoesNotExist()
            composeRule.runOnIdle { account = AuthAccountState.Authenticated(43L, "阿青") }
            composeRule.onNodeWithTag("account_avatar").assertDoesNotExist()
            composeRule.onNodeWithText("阿").assertIsDisplayed()
        } finally {
            BiliCoverImageLoader.clearCache(context)
        }
    }

    @Test
    fun startupAndSubtitleRequestsShareTheTwelveHourRefreshWindow() = runBlocking {
        val checks = CopyOnWriteArrayList<String>()
        var now = 1_700_000_000_000L
        val client = scriptedClient { request ->
            checks += request.url.encodedPath
            request.reply(200, """{"code":0,"data":{"refresh":false}}""".toByteArray())
        }
        NativeStorage(context, newDatabase()).use { storage ->
            val credentials = BiliCredentialStore(storage)
            credentials.save(BiliCredentials(
                sessdata = "session", biliJct = "csrf", dedeUserId = "42", refreshToken = "refresh"
            ))
            val manager = BiliAuthManager(context, credentials, client, clockMs = { now })
            val network = HttpNetwork(
                client,
                authCookies = manager::currentAuthCookies,
                beforeBiliRequest = { manager.ensureSessionFresh() },
                requests = manager.requests
            )
            val subtitle = JSONObject().put("url", "https://api.bilibili.com/x/player/wbi/v2").put("credentials", "include")
            manager.initialize()
            val startup = async(start = CoroutineStart.UNDISPATCHED) { manager.ensureSessionFresh() }
            network.prepareRequest(subtitle)
            assertEquals(SessionRefreshResult.NotNeeded, startup.await())
            val info = "/x/passport-login/web/cookie/info"
            assertEquals(listOf(info), checks)

            now += TimeUnit.HOURS.toMillis(12) - 1
            val restarted = BiliAuthManager(context, credentials, client, clockMs = { now })
            assertEquals(SessionRefreshResult.SkippedThrottled, restarted.ensureSessionFresh())
            assertEquals(listOf(info), checks)
            now++
            network.prepareRequest(subtitle)
            assertEquals(listOf(info, info), checks)
        }
    }

    @Test
    fun correspondPathRsaOaepAndFullRefreshTokenRotationFlowWork() = runBlocking {
        // 1. Official key produces 1024-bit (256 lowercase hex chars) OAEP ciphertext.
        val officialHex = computeCorrespondPath(1700000000000L)
        assertEquals(256, officialHex.length)
        assertTrue(officialHex.matches(Regex("^[0-9a-f]{256}$")))

        // 2. Round-trip decryptability with RSA-OAEP(SHA-256, MGF1-SHA-256) using a generated key pair.
        val keyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(1024) }.generateKeyPair()
        val testPem = "-----BEGIN PUBLIC KEY-----\n" +
            Base64.getEncoder().encodeToString(keyPair.public.encoded) +
            "\n-----END PUBLIC KEY-----"
        val testHex = computeCorrespondPath(1700000123456L, testPem)
        val ciphertext = testHex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        val decryptCipher = Cipher.getInstance("RSA/ECB/OAEPPadding").apply {
            init(
                Cipher.DECRYPT_MODE,
                keyPair.private,
                OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT)
            )
        }
        assertEquals("refresh_1700000123456", decryptCipher.doFinal(ciphertext).decodeToString())

        // 3. Full mock HTTP refresh rotation: cookie/info -> correspond/1/<hex> -> cookie/refresh -> confirm/refresh.
        val db = newDatabase()
        val visitedPaths = CopyOnWriteArrayList<String>()
        var refreshBodyText = ""
        var confirmBodyText = ""
        var confirmCookieHeader = ""
        var nowMs = 1_700_000_000_000L

        val client = scriptedClient { req ->
            visitedPaths += req.url.encodedPath
            assertEquals(BILI_USER_AGENT, req.header("User-Agent"))
            assertEquals(BILI_REFERER, req.header("Referer"))
            if (req.url.encodedPath.startsWith("/correspond/1/")) {
                assertNull(req.header("Origin"))
            } else {
                assertEquals(BILI_ORIGIN, req.header("Origin"))
            }
            when {
                req.url.encodedPath == "/x/passport-login/web/cookie/info" -> {
                    assertEquals("old_jct", req.url.queryParameter("csrf"))
                    req.reply(
                        200,
                        """{"code":0,"data":{"refresh":true,"timestamp":1700000000000}}""".toByteArray()
                    )
                }
                req.url.encodedPath.startsWith("/correspond/1/") -> {
                    val hexPart = req.url.encodedPath.removePrefix("/correspond/1/")
                    assertEquals(256, hexPart.length)
                    req.reply(
                        200,
                        """<!doctype html><html><body><div id="1-name">csrf_from_correspond</div></body></html>""".toByteArray()
                    )
                }
                req.url.encodedPath == "/x/passport-login/web/cookie/refresh" -> {
                    refreshBodyText = Buffer().apply { req.body!!.writeTo(this) }.readUtf8()
                    req.reply(
                        200,
                        """{"code":0,"data":{"status":0,"refresh_token":"rotated_refresh_token"}}""".toByteArray(),
                        "Set-Cookie", "SESSDATA=rotated%2Csess%2Cvalue; Domain=.bilibili.com; Path=/; HttpOnly",
                        "Set-Cookie", "bili_jct=rotated_jct; Domain=.bilibili.com; Path=/"
                    )
                }
                req.url.encodedPath == "/x/passport-login/web/confirm/refresh" -> {
                    confirmBodyText = Buffer().apply { req.body!!.writeTo(this) }.readUtf8()
                    confirmCookieHeader = req.header("Cookie").orEmpty()
                    req.reply(200, """{"code":0,"message":"0"}""".toByteArray())
                }
                else -> req.reply(404)
            }
        }

        NativeStorage(context, db).use { storage ->
            val credStore = BiliCredentialStore(storage)
            credStore.save(
                BiliCredentials(
                    sessdata = "old%2Csess%2Cvalue",
                    biliJct = "old_jct",
                    dedeUserId = "42001",
                    refreshToken = "old_refresh_token",
                    buvid3 = "b3",
                    buvid4 = "b4"
                )
            )
            val manager = BiliAuthManager(context, credStore, client, clockMs = { nowMs })
            val first = manager.ensureSessionFresh()
            assertTrue(first is SessionRefreshResult.Refreshed)
            val rotated = (first as SessionRefreshResult.Refreshed).credentials
            assertEquals("rotated%2Csess%2Cvalue", rotated.sessdata)
            assertEquals("rotated_jct", rotated.biliJct)
            assertEquals("rotated_refresh_token", rotated.refreshToken)

            assertTrue(refreshBodyText.contains("csrf=old_jct"))
            assertTrue(refreshBodyText.contains("refresh_csrf=csrf_from_correspond"))
            assertTrue(refreshBodyText.contains("source=main_web"))
            assertTrue(refreshBodyText.contains("refresh_token=old_refresh_token"))

            assertTrue(confirmBodyText.contains("csrf=rotated_jct"))
            assertTrue(confirmBodyText.contains("refresh_token=old_refresh_token"))
            assertTrue(confirmCookieHeader.contains("SESSDATA=rotated%2Csess%2Cvalue"))
            assertEquals(4, visitedPaths.size)

            // Subsequent non-forced check within 12h is throttled with zero network calls.
            nowMs += 60_000L
            val second = manager.ensureSessionFresh()
            assertEquals(SessionRefreshResult.SkippedThrottled, second)
            assertEquals(4, visitedPaths.size)
        }
    }

    @Test
    fun loggedInOkHttpAndReaderHostFetchWbiSignedAiZhSubtitlesAndLogoutCleansUp() = runBlocking {
        val db = newDatabase()
        val sessdata = "logged%2Cin%2Csessdata"
        var wbiCookieHeader = ""
        val requestedPaths = CopyOnWriteArrayList<String>()
        var wbiUserAgentHeader = ""
        var wbiOriginHeader = ""
        var wbiQueryWrid: String? = null
        var wbiQueryWts: String? = null
        var wbiQueryDmImgStr: String? = null
        var wbiQueryDmCoverImgStr: String? = null
        var wbiQueryDmImgList: String? = null

        val client = scriptedClient { req ->
            requestedPaths += req.url.encodedPath
            when (req.url.host) {
                "api.bilibili.com" -> when (req.url.encodedPath) {
                    "/x/frontend/finger/spi" -> req.reply(200, """{"code":0,"data":{"b_3":"anon3","b_4":"anon4"}}""".toByteArray())
                    "/x/web-interface/nav" -> req.reply(
                        200,
                        """{"code":0,"data":{"isLogin":true,"mid":5566,"uname":"已登录读者","face":"https://i0.hdslb.com/a.png","wbi_img":{"img_url":"https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png","sub_url":"https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"}}}""".toByteArray()
                    )
                    "/x/web-interface/view" -> {
                        assertEquals("buvid3=anon3; buvid4=anon4", req.header("Cookie"))
                        req.reply(
                            200,
                            """{"code":0,"data":{"aid":42,"bvid":"BV1mAam6tEL8","title":"登录态 AI 字幕","owner":{"name":"作者"},"desc":"","pages":[{"page":1,"part":"P1","cid":101,"duration":60}]}}""".toByteArray()
                        )
                    }
                    "/x/tag/archive/tags" -> req.reply(200, """{"code":0,"data":[]}""".toByteArray())
                    "/x/player/wbi/v2" -> {
                        wbiCookieHeader = req.header("Cookie").orEmpty()
                        wbiUserAgentHeader = req.header("User-Agent").orEmpty()
                        wbiOriginHeader = req.header("Origin").orEmpty()
                        wbiQueryWrid = req.url.queryParameter("w_rid")
                        wbiQueryWts = req.url.queryParameter("wts")
                        wbiQueryDmImgStr = req.url.queryParameter("dm_img_str")
                        wbiQueryDmCoverImgStr = req.url.queryParameter("dm_cover_img_str")
                        wbiQueryDmImgList = req.url.queryParameter("dm_img_list")
                        req.reply(
                            200,
                            """{"code":0,"data":{"login_mid":5566,"subtitle":{"subtitles":[{"id_str":"88","lan":"ai-zh","lan_doc":"中文（自动生成）","subtitle_url":"//aisubtitle.hdslb.com/ai-zh"}]}}}""".toByteArray()
                        )
                    }
                    "/x/v3/fav/resource/list" -> req.reply(
                        200,
                        """{"code":0,"data":{"medias":[{"bvid":"BV1mAam6tEL8","title":"目录预览","cover":"//i0.hdslb.com/fav.jpg"}]}}""".toByteArray()
                    )
                    "/x/web-interface/history/cursor" -> req.reply(
                        200,
                        """{"code":0,"data":{"list":[{"history":{"business":"archive","bvid":"BV1mAam6tEL8"},"title":"观看历史","cover":"//i0.hdslb.com/history.jpg","duration":95,"progress":35}]}}""".toByteArray()
                    )
                    "/x/v2/history/toview/web" -> req.reply(
                        200,
                        """{"code":0,"data":{"list":[{"bvid":"BV1mAam6tEL8","aid":42,"title":"稍后再看示例","pic":"//i0.hdslb.com/later.jpg","owner":{"name":"作者"},"duration":95,"state":0}]}}""".toByteArray()
                    )
                    else -> req.reply(404)
                }
                "aisubtitle.hdslb.com" -> req.reply(
                    200,
                    """{"body":[{"from":0,"to":8,"content":"登录态获取的AI字幕正文"}]}""".toByteArray()
                )
                else -> req.reply(404)
            }
        }

        val storage = NativeStorage(context, db)
        val credStore = BiliCredentialStore(storage)
        credStore.save(
            BiliCredentials(
                sessdata = sessdata,
                biliJct = "live_jct",
                dedeUserId = "5566",
                buvid3 = "live_b3",
                buvid4 = "live_b4",
                uname = "已登录读者"
            )
        )
        val manager = BiliAuthManager(context, credStore, client)
        val http = NativeHttp(
            client = client,
            authCookies = manager::currentAuthCookies,
            beforeBiliRequest = { manager.ensureSessionFresh() },
            requests = manager.requests
        )
        val host = ReaderHost(context, storage, http)
        val store = ReaderStore(context, host, UiBootstrapPrefs(context), authManager = manager)

        try {
            manager.initialize()
            assertEquals(AuthAccountState.Authenticated(mid = 5566L, uname = "已登录读者"), store.accountState.value)

            val event = host.open("BV1mAam6tEL8")
            val clip = JSONObject(event.json).getJSONObject("snapshot").getJSONObject("clip")
            assertEquals("ready", clip.getString("subtitleFetchState"))
            assertEquals("ai-zh", clip.getString("selectedSubtitleLang"))
            assertEquals("登录态获取的AI字幕正文", clip.getJSONArray("subtitleBody").getJSONObject(0).getString("content"))

            // Verify Cookie header preserved raw %2C and /x/player/wbi/v2 carried browser headers + WBI signature params.
            assertTrue(wbiCookieHeader.contains("SESSDATA=$sessdata"))
            assertFalse(wbiCookieHeader.contains("bili_jct"))
            assertTrue(wbiCookieHeader.contains("buvid3=live_b3"))
            assertTrue(wbiCookieHeader.contains("DedeUserID=5566"))
            assertEquals(BILI_USER_AGENT, wbiUserAgentHeader)
            assertEquals(BILI_ORIGIN, wbiOriginHeader)
            assertNotNull(wbiQueryWrid)
            assertEquals(32, wbiQueryWrid!!.length)
            assertNotNull(wbiQueryWts)
            assertEquals("bm8gd2ViZ2", wbiQueryDmImgStr)
            assertEquals("bm8gd2ViZ2wgZXh0ZW5zaW", wbiQueryDmCoverImgStr)
            assertEquals("[]", wbiQueryDmImgList)

            // Verify ReaderHost auth & ReaderStore typed personal library query.
            val probed = JSONObject(host.dispatch("probeBiliAccount", JSONArray()))
            assertTrue(probed.getBoolean("isLogin"))
            assertEquals(5566L, probed.getLong("mid"))

            val wlPage = store.queryPersonalLibraryPage(source = "watchlater").getOrThrow()
            assertEquals(1, wlPage.items.size)
            assertEquals("BV1mAam6tEL8", wlPage.items[0].bvid)
            assertEquals("//i0.hdslb.com/later.jpg", wlPage.items.single().coverUrl)
            val folder = PersonalFolderItem("42", "技术", 1, "created_folder")
            val preview = store.queryFolderPreview(folder).getOrThrow().single()
            assertEquals("//i0.hdslb.com/fav.jpg", preview.coverUrl)
            assertEquals(1, requestedPaths.count { it == "/x/web-interface/nav" })
            assertEquals(1, requestedPaths.count { it == "/x/player/wbi/v2" })
            assertFalse(requestedPaths.contains("/x/web-interface/history/cursor"))
            val history = store.queryWatchHistoryPage().getOrThrow().items.single()
            assertEquals("//i0.hdslb.com/history.jpg", history.coverUrl)
            assertEquals(35, history.progressSec)

            // Verify logout deletes Keystore credentials, clears auth cookies, and propagates directly to store.accountState.
            var clearProcessTriggered = false
            manager.logout { clearProcessTriggered = true }
            assertTrue(clearProcessTriggered)
            assertNull(credStore.read())
            assertTrue(manager.currentAuthCookies().isEmpty())
            assertEquals(AuthAccountState.Anonymous, store.accountState.value)
        } finally {
            store.close()
            host.close()
        }
        val disconnected = scriptedClient { throw java.net.UnknownHostException() }
        val offline = ReaderHost(context, NativeStorage(context, db), NativeHttp(disconnected))
        try {
            assertTrue(runCatching { offline.open("BV1mAam6tEL8") }.isFailure)
        } finally {
            offline.close()
        }
    }

    @Test
    fun qrHandoffRejectsRedirectsWrongOriginsAndSessionSubstitution() {
        val target = "https://account.bilibili.com/h5/account-h5/auth/scan-web"
        val url = "$target?navhide=1&callback=close&qrcode_key=abc123&from="
        val session = requireNotNull(QrGenerateResult.parse(url, "abc123"))
        assertEquals(url, session.buildBiliQrDeepLink().getQueryParameter("url"))
        assertNull(QrGenerateResult.parse(url.replace("account.bilibili.com", "account.bilibili.com.invalid"), "abc123"))
        assertNull(QrGenerateResult.parse(url.replace("close", "https://example.org"), "abc123"))
        assertNull(QrGenerateResult.parse(url, "abc456"))
        assertNull(QrGenerateResult.parse("$url&qrcode_key=abc456", "abc123"))
        assertNull(QrGenerateResult.parse("$url&redirect=https://example.org", "abc123"))
    }

    @Test
    fun qrBitmapDeepLinkAndLoginWebViewHelpersWork() {
        val qrUrl = "https://passport.bilibili.com/h5-app/passport/login/scan?navhide=1&qrcode_key=abc123"
        val bitmap = generateQrBitmap(qrUrl, sizePx = 256)
        assertEquals(256, bitmap.width)
        assertEquals(256, bitmap.height)
        val deepLink = requireNotNull(QrGenerateResult.parse(qrUrl, "abc123")).buildBiliQrDeepLink()
        assertEquals("bilibili", deepLink.scheme)
        assertEquals("browser", deepLink.host)

        val loginIntent = authLoginIntent(
            context,
            MobileSettings(readerTheme = ReaderThemeMode.DARK, readerPalette = ReaderPalette.EDITORIAL, readerFontSizeScale = 120)
        )
        assertEquals(120, resolveLibraryTheme(loginIntent).fontSizeScale)
        assertEquals(MODE_LOGIN, loginIntent.getStringExtra(EXTRA_MODE))
        assertEquals("dark", loginIntent.getStringExtra(EXTRA_THEME_MODE))
        assertEquals("editorial", loginIntent.getStringExtra(EXTRA_PALETTE))

        val clearIntent = clearAuthWebDataIntent(context)
        assertEquals(MODE_CLEAR_ONLY, clearIntent.getStringExtra(EXTRA_MODE))

        assertTrue(loginAllowedPage(Uri.parse(OFFICIAL_H5_LOGIN_URL)))
        assertTrue(loginAllowedPage(Uri.parse("https://passport.biligame.com/x/passport-login/web/crossDomain")))
        assertFalse(loginAllowedPage(Uri.parse("https://evil.example.org/login")))
        assertFalse(loginAllowedPage(Uri.parse("http://passport.bilibili.com/h5-app/passport/login")))

        val parsedCookies = parseWebViewCookieString("SESSDATA=keep%2Cencoded; bili_jct=abc; DedeUserID=101")
        assertEquals("keep%2Cencoded", parsedCookies["SESSDATA"])

        // B-H1: Strict validation of official HTTPS URLs (reject backslash, userinfo, non-443 port, http, control chars).
        assertTrue(isSafeOfficialHttpsUrl("https://passport.bilibili.com/h5-app/passport/risk?token=abc"))
        assertTrue(isSafeOfficialHttpsUrl("https://bilibili.com/"))
        assertTrue(isSafeOfficialHttpsUrl("https://passport.biligame.com/x/passport-login/web/crossDomain"))
        assertFalse(isSafeOfficialHttpsUrl("""https://evil.com\@bilibili.com"""))
        assertFalse(isSafeOfficialHttpsUrl("https://user:pass@bilibili.com/"))
        assertFalse(isSafeOfficialHttpsUrl("https://bilibili.com:8443/"))
        assertFalse(isSafeOfficialHttpsUrl("http://bilibili.com/"))
        assertFalse(isSafeOfficialHttpsUrl("https://bilibili.com.evil.com/"))
        assertFalse(isSafeOfficialHttpsUrl("https://passport.bilibili.com/\r\nfoo"))
        assertFalse(isSafeOfficialHttpsUrl(null))
        assertFalse(isSafeOfficialHttpsUrl("   "))
    }

    @Test
    fun changingAccountsBeforeLogoutKeepsTheNewSessionAndSkipsWebCleanup() = runBlocking {
        val client = scriptedClient { request ->
            when (request.url.encodedPath) {
                "/x/web-interface/nav" -> request.reply(
                    200, """{"code":0,"data":{"isLogin":true,"mid":42,"uname":"新账号"}}""".toByteArray()
                )
                else -> request.reply(404)
            }
        }
        NativeStorage(context, newDatabase()).use { storage ->
            val credentials = BiliCredentialStore(storage)
            credentials.save(BiliCredentials(UUID.randomUUID().toString(), UUID.randomUUID().toString(), "41"))
            val manager = BiliAuthManager(context, credentials, client)
            val original = manager.initialize() as AuthAccountState.Authenticated
            val value = UUID.randomUUID().toString()
            val replacement = manager.loginWithManualCookie(
                "SESSDATA=$value; bili_jct=$value; DedeUserID=42; buvid3=$value; buvid4=$value"
            ).getOrThrow()

            var cleanups = 0
            manager.logout(expectedMid = original.mid) { cleanups++ }.getOrThrow()
            assertEquals(0, cleanups)
            assertEquals(replacement, manager.accountState.value)
            assertEquals(replacement.mid, credentials.read()?.midOrZero())
            assertTrue(manager.hasStoredSession())

            manager.logout(expectedMid = replacement.mid) { cleanups++ }.getOrThrow()
            assertEquals(1, cleanups)
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)
            assertNull(credentials.read())
        }
    }

    @Test
    fun authManagerDisablesRedirectsRejectsInvalidManualCookieAndPreventsLogoutRefreshRace() = runBlocking {
        // 1. Redirects and automatic CookieJar must be forcibly disabled on BiliAuthManager.secureClient.
        val redirectDb = newDatabase()
        val visitedHosts = CopyOnWriteArrayList<String>()
        val customJar = object : CookieJar {
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) = Unit
            override fun loadForRequest(url: HttpUrl): List<Cookie> = emptyList()
        }
        val redirectClient = OkHttpClient.Builder()
            .proxy(Proxy.NO_PROXY)
            .followRedirects(true)
            .followSslRedirects(true)
            .cookieJar(customJar)
            .addInterceptor { chain ->
                val req = chain.request()
                visitedHosts += req.url.host
                req.reply(302, headers = arrayOf("Location", "https://evil.example.org/steal"))
            }
            .build()
        NativeStorage(context, redirectDb).use { storage ->
            val credStore = BiliCredentialStore(storage)
            credStore.save(
                BiliCredentials(
                    sessdata = "secret%2Csess",
                    biliJct = "jct_1",
                    dedeUserId = "42001",
                    refreshToken = "rt_1",
                    buvid3 = "b3",
                    buvid4 = "b4"
                )
            )
            val manager = BiliAuthManager(context, credStore, redirectClient)
            assertFalse(manager.secureClient.followRedirects)
            assertFalse(manager.secureClient.followSslRedirects)
            assertEquals(CookieJar.NO_COOKIES, manager.secureClient.cookieJar)

            // B-M4: constructor must not synchronously hydrate credentials from Keystore/SQLite.
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)
            assertFalse(manager.hasStoredSession())

            val loadedState = manager.initialize()
            assertTrue(loadedState is AuthAccountState.Authenticated)
            assertTrue(manager.hasStoredSession())

            val refreshResult = manager.ensureSessionFresh(force = true)
            assertTrue(refreshResult is SessionRefreshResult.Failed)
            assertEquals(listOf("passport.bilibili.com"), visitedHosts)
        }

        // 2. A-L7: loginWithManualCookie rejects invalid/expired credentials before committing to Keystore.
        val manualDb = newDatabase()
        var navResponse = """{"code":-101,"message":"账号未登录","data":{"isLogin":false}}"""
        val manualClient = scriptedClient { req ->
            when (req.url.encodedPath) {
                "/x/frontend/finger/spi" -> req.reply(200, """{"code":0,"data":{"b_3":"mb3","b_4":"mb4"}}""".toByteArray())
                "/x/web-interface/nav" -> req.reply(200, navResponse.toByteArray())
                else -> req.reply(404)
            }
        }
        NativeStorage(context, manualDb).use { storage ->
            val credStore = BiliCredentialStore(storage)
            val manager = BiliAuthManager(context, credStore, manualClient)
            val rejected = manager.loginWithManualCookie("SESSDATA=bad%2Cval; bili_jct=bad_jct; DedeUserID=999")
            assertTrue(rejected.isFailure)
            assertTrue(rejected.exceptionOrNull() is IllegalArgumentException)
            assertNull(credStore.read())
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)

            navResponse = """{"code":0,"data":{"isLogin":true,"mid":999,"uname":"手动登录用户","face":"https://i0.hdslb.com/f.png"}}"""
            val mismatched = manager.loginWithManualCookie("SESSDATA=good%2Cval; bili_jct=good_jct; DedeUserID=888")
            assertTrue(mismatched.isFailure)
            assertNull(credStore.read())
            val accepted = manager.loginWithManualCookie("SESSDATA=good%2Cval; bili_jct=good_jct; DedeUserID=999")
            assertTrue(accepted.isSuccess)
            assertEquals("手动登录用户", accepted.getOrThrow().uname)
            assertEquals("good%2Cval", credStore.read()?.sessdata)
        }

        // 3. B-H4: logout during an in-flight ensureSessionFresh must never be overwritten by the stale refresh.
        val raceDb = newDatabase()
        val enteredConfirm = CountDownLatch(1)
        val allowConfirmFinish = CountDownLatch(1)
        val raceClient = scriptedClient { req ->
            when {
                req.url.encodedPath == "/x/passport-login/web/cookie/info" ->
                    req.reply(200, """{"code":0,"data":{"refresh":true,"timestamp":1700000000000}}""".toByteArray())
                req.url.encodedPath.startsWith("/correspond/1/") ->
                    req.reply(200, """<div id="1-name">csrf_race</div>""".toByteArray())
                req.url.encodedPath == "/x/passport-login/web/cookie/refresh" ->
                    req.reply(
                        200,
                        """{"code":0,"data":{"status":0,"refresh_token":"new_rt"}}""".toByteArray(),
                        "Set-Cookie", "SESSDATA=new%2Csess; Domain=.bilibili.com; Path=/",
                        "Set-Cookie", "bili_jct=new_jct; Domain=.bilibili.com; Path=/"
                    )
                req.url.encodedPath == "/x/passport-login/web/confirm/refresh" -> {
                    enteredConfirm.countDown()
                    allowConfirmFinish.await(5, TimeUnit.SECONDS)
                    req.reply(200, """{"code":0,"message":"0"}""".toByteArray())
                }
                else -> req.reply(404)
            }
        }
        NativeStorage(context, raceDb).use { storage ->
            val credStore = BiliCredentialStore(storage)
            credStore.save(
                BiliCredentials(
                    sessdata = "old%2Csess",
                    biliJct = "old_jct",
                    dedeUserId = "42001",
                    refreshToken = "old_rt",
                    buvid3 = "b3",
                    buvid4 = "b4"
                )
            )
            val manager = BiliAuthManager(context, credStore, raceClient)
            manager.initialize()

            val refreshJob = async(Dispatchers.IO) { manager.ensureSessionFresh(force = true) }
            assertTrue(enteredConfirm.await(5, TimeUnit.SECONDS))

            // Logout while refresh is mid-flight; must return immediately without blocking on refreshMutex.
            manager.logout(launchClearAuthProcess = {})
            assertNull(credStore.read())
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)

            allowConfirmFinish.countDown()
            val refreshOutcome = refreshJob.await()
            assertEquals(SessionRefreshResult.NotNeeded, refreshOutcome)
            assertNull(credStore.read())
            assertTrue(manager.currentAuthCookies().isEmpty())
            assertEquals(AuthAccountState.Anonymous, manager.accountState.value)
        }
    }

    @Test
    fun favoritesDirectoryPreviewsAndFolderSearchOpenVideosIndependently() {
        var openedVideo: String? = null
        var openedLogin = false
        var openedOfficialWeb = false
        var requestedKeyword = ""
        var loadedPage = 0
        val folders = listOf(
            PersonalFolderItem(id = "f1", title = "技术精读", count = 12, kind = "created_folder"),
            PersonalFolderItem(id = "f2", title = "设计访谈", count = 5, kind = "created_folder"),
            PersonalFolderItem(id = "f3", title = "音乐", count = 8, kind = "created_folder"),
            PersonalFolderItem(id = "f4", title = "游戏", count = 4, kind = "created_folder"),
            PersonalFolderItem(id = "f5", title = "科技", count = 9, kind = "created_folder"),
            PersonalFolderItem(id = "f6", title = "学习", count = 3, kind = "collected_folder")
        )
        val seasons = listOf(
            PersonalFolderItem(id = "s1", title = "系统编程合集", count = 8, kind = "collected_season", seasonId = "s1")
        )
        val items = listOf(
            PersonalLibraryItem(
                bvid = "BV1aA1111111",
                aid = 1001L,
                title = "深入理解 Android Keystore",
                author = "安全实验室",
                durationSec = 615,
                input = "https://www.bilibili.com/video/BV1aA1111111"
            ),
            PersonalLibraryItem(
                bvid = "BV1bB2222222", aid = 1002L, title = "Kotlin 协程与结构化并发",
                author = "移动开发", durationSec = 315, input = "https://www.bilibili.com/video/BV1bB2222222"
            ),
            PersonalLibraryItem(
                bvid = "BV1cC3333333", aid = 1003L, title = "布局入门",
                author = "设计研究", durationSec = 125, input = "https://www.bilibili.com/video/BV1cC3333333"
            )
        )

        composeRule.setContent {
            var account by remember { mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous) }

            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.FLYME) {
                FavoritesContent(
                    accountState = account,
                    loadFolders = { Result.success(folders + seasons) },
                    loadPreview = { Result.success(items) },
                    loadVideos = { _, page, keyword ->
                        loadedPage = page
                        requestedKeyword = keyword
                        Result.success(PersonalLibraryPage(items, hasMore = true, page = page, totalCount = 24))
                    },
                    officialError = null,
                    onBack = {},
                    onOpenVideo = { openedVideo = it },
                    onOpenAuthLogin = {
                        openedLogin = true
                        account = AuthAccountState.Authenticated(mid = 42001L, uname = "测试读者")
                    },
                    onOpenOfficialWeb = { openedOfficialWeb = true }
                )
            }
        }

        // Anonymous prompt + fallback button
        composeRule.onNodeWithTag("favorites_screen").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_official_web_button").performClick()
        assertTrue(openedOfficialWeb)

        // Tap login -> switches to authenticated Favorites / Subscriptions segmented screen
        composeRule.onNodeWithTag("favorites_login_button")
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertTrue(openedLogin)

        composeRule.onNodeWithTag("favorites_tabs").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_folder_f1").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_preview_f1_BV1cC3333333").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_list").performScrollToNode(hasTestTag("favorites_folder_f6"))
        composeRule.onNodeWithTag("favorites_folder_f6").performClick()
        composeRule.onNodeWithTag("favorites_back_button").performClick()
        composeRule.onNodeWithTag("favorites_folder_f6").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_list").performScrollToNode(hasTestTag("favorites_search_input"))
        composeRule.onNodeWithTag("favorites_search_input").performTextInput("设计")
        composeRule.onNodeWithTag("favorites_folder_f1").assertDoesNotExist()
        composeRule.onNodeWithTag("favorites_preview_f2_BV1aA1111111").performClick()
        assertEquals(items.first().input, openedVideo)
        openedVideo = null
        composeRule.onNodeWithTag("favorites_folder_f2").performClick()
        composeRule.onNodeWithTag("favorites_item_BV1aA1111111").assertIsDisplayed()
        composeRule.onNodeWithTag("favorites_back_button").performClick()
        composeRule.onNodeWithTag("favorites_folder_f1").assertDoesNotExist()
        composeRule.onNodeWithTag("favorites_folder_f2").assertIsDisplayed()

        composeRule.onNodeWithText("订阅合集").performClick()
        composeRule.onNodeWithTag("favorites_folder_s1").performClick()
        composeRule.onNodeWithTag("favorites_search_input").performTextInput("Keystore")
        composeRule.mainClock.advanceTimeUntil(5000) { requestedKeyword == "Keystore" }
        composeRule.onNodeWithTag("favorites_load_more").performScrollTo().performClick()
        composeRule.runOnIdle { assertEquals(2, loadedPage) }

        composeRule.onNodeWithTag("favorites_item_BV1aA1111111")
            .performScrollTo()
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertEquals("https://www.bilibili.com/video/BV1aA1111111", openedVideo)
    }

    @Test
    fun watchLaterReflowsCardsAndKeepsSearchAndPaginationFullWidth() {
        val first = PersonalLibraryItem("BV1aA1111111", 101L, "第一条", "作者", 72, input = "BV1aA1111111")
        val second = first.copy(bvid = "BV1bB2222222", aid = 102L, title = "第二条", input = "BV1bB2222222")
        val third = first.copy(bvid = "BV1cC3333333", aid = 103L, title = "第三条", input = "BV1cC3333333")
        var width by mutableStateOf(412.dp)
        var loadedMore = false
        composeRule.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.ForcedSize(DpSize(width, 900.dp))) {
                BiliScriptTheme(ReaderThemeMode.LIGHT, ReaderPalette.EDITORIAL) {
                    WatchLaterContent(
                        accountState = AuthAccountState.Authenticated(mid = 42L, uname = "测试"),
                        keyword = "",
                        pageState = PersonalLibraryPage(listOf(first, second, third), hasMore = true, page = 1),
                        loading = false,
                        loadingMore = false,
                        errorMessage = null,
                        officialError = null,
                        onBack = {},
                        onKeywordChange = {},
                        onRefresh = {},
                        onLoadMore = { loadedMore = true },
                        onOpenVideo = {},
                        onOpenAuthLogin = {},
                        onOpenOfficialWeb = {}
                    )
                }
            }
        }
        val start = composeRule.onNodeWithTag("watch_later_item_${first.bvid}")
        val next = composeRule.onNodeWithTag("watch_later_item_${second.bvid}")
        assertTrue(start.getUnclippedBoundsInRoot().top < next.getUnclippedBoundsInRoot().top)
        composeRule.runOnIdle { width = 840.dp }
        val left = start.getUnclippedBoundsInRoot()
        val right = next.getUnclippedBoundsInRoot()
        assertEquals(left.top, right.top)
        assertTrue(right.left > left.right)
        val search = composeRule.onNodeWithTag("watch_later_search_input").getUnclippedBoundsInRoot()
        assertTrue(search.width > left.width)
        val last = composeRule.onNodeWithTag("watch_later_item_${third.bvid}").getUnclippedBoundsInRoot()
        val more = composeRule.onNodeWithTag("watch_later_load_more")
        assertTrue(more.getUnclippedBoundsInRoot().top >= last.bottom)
        assertTrue(more.getUnclippedBoundsInRoot().left > left.right)
        more.performClick()
        assertTrue(loadedMore)
    }

    @Test
    fun watchHistoryContentSupportsAnonymousFallbackAndAuthenticatedLocalFilter() {
        var openedVideo: String? = null
        var openedOfficialWeb = false
        var loadedMore = false
        val historyItems = listOf(
            WatchHistoryItem(
                id = "BV1his000001",
                bvid = "BV1his000001",
                aid = 2001L,
                epId = 0L,
                business = "archive",
                title = "Compose 动画深入剖析",
                author = "界面工坊",
                durationSec = 900,
                progressSec = 320,
                viewAtSec = 1765700000L,
                input = "https://www.bilibili.com/video/BV1his000001"
            ),
            WatchHistoryItem(
                id = "ep98765",
                bvid = "",
                aid = 0L,
                epId = 98765L,
                business = "pgc",
                title = "纪录片第一集",
                author = "纪录片频道",
                durationSec = 10550,
                progressSec = 6514,
                viewAtSec = 1765690000L,
                input = "https://www.bilibili.com/bangumi/play/ep98765"
            )
        )

        val haptics = composeRule.setContentRecordingHaptics {
            var account by remember { mutableStateOf<AuthAccountState>(AuthAccountState.Anonymous) }
            var keyword by remember { mutableStateOf("") }

            BiliScriptTheme(mode = ReaderThemeMode.LIGHT, palette = ReaderPalette.EDITORIAL) {
                WatchHistoryContent(
                    accountState = account,
                    items = historyItems,
                    keyword = keyword,
                    hasMore = true,
                    loading = false,
                    loadingMore = false,
                    errorMessage = null,
                    officialError = null,
                    onBack = {},
                    onKeywordChange = { keyword = it },
                    onRefresh = {},
                    onLoadMore = { loadedMore = true },
                    onOpenVideo = { openedVideo = it },
                    onOpenAuthLogin = {
                        account = AuthAccountState.Authenticated(mid = 52001L, uname = "历史测试员")
                    },
                    onOpenOfficialWeb = { openedOfficialWeb = true }
                )
            }
        }

        composeRule.onNodeWithTag("watch_history_official_web_button").performClick()
        assertTrue(openedOfficialWeb)

        composeRule.onNodeWithTag("watch_history_login_button").performClick()
        composeRule.onNodeWithTag("watch_history_item_BV1his000001").assertIsDisplayed()
        composeRule.onNodeWithTag("watch_history_list").performTouchInput {
            swipeDown(startY = height * 0.3f, endY = height * 0.85f)
        }
        composeRule.waitForIdle()
        assertEquals(listOf(HapticFeedbackType.GestureThresholdActivate), haptics)
        composeRule.onNodeWithTag("watch_history_item_ep98765").assertIsDisplayed()
        composeRule.onNodeWithText("5:20 / 15:00", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("1:48:34 / 2:55:50", useUnmergedTree = true).assertIsDisplayed()

        composeRule.onNodeWithTag("watch_history_search_input").performTextInput("纪录片")
        composeRule.onNodeWithTag("watch_history_item_ep98765").assertIsDisplayed()
        composeRule.onNodeWithTag("watch_history_item_BV1his000001").assertDoesNotExist()

        composeRule.onNodeWithTag("watch_history_item_ep98765").performClick()
        assertEquals("https://www.bilibili.com/bangumi/play/ep98765", openedVideo)

        composeRule.onNodeWithTag("watch_history_search_clear").performClick()
        composeRule.onNodeWithTag("watch_history_load_more").performClick()
        assertTrue(loadedMore)
    }

    @Test
    fun authLoginScreenSurfacesRiskVerificationBannerExplicitly() {
        var clickedVerifyUrl: String? = null
        val url = "https://passport.bilibili.com/h5-app/passport/risk?token=abc"

        composeRule.setContent {
            BiliScriptTheme(mode = ReaderThemeMode.DARK, palette = ReaderPalette.EDITORIAL) {
                BiliAuthLoginContent(
                    accountState = AuthAccountState.Anonymous,
                    qrState = QrLoginUiState.RiskVerification(
                        verifyUrl = url,
                        message = "当前账号触发 B 站安全风险验证，请完成官方安全验证或改用官方网页登录。"
                    ),
                    actionNotice = null,
                    actionIsError = false,
                    savingQr = false,
                    webLoginBusy = false,
                    onBack = {},
                    onRefreshQr = {},
                    onOneTapConfirm = {},
                    onSaveAndScan = {},
                    onOpenRiskVerify = { clickedVerifyUrl = it },
                    onOpenOfficialWebLogin = {},
                    onOpenManualCookie = {},
                    onRequestLogout = {}
                )
            }
        }

        composeRule.onNodeWithTag("auth_risk_verification_banner").assertIsDisplayed()
        composeRule.onNodeWithText("passport.bilibili.com").assertIsDisplayed()
        composeRule.onNodeWithText(url).assertDoesNotExist()
        composeRule.onNodeWithTag("auth_risk_verify_action")
            .assertHeightIsAtLeast(44.dp)
            .performClick()
        assertEquals(url, clickedVerifyUrl)
    }
}
