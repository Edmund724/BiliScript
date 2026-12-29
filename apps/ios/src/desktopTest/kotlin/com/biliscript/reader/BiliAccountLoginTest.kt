package com.biliscript.reader

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.test.*
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.core.QrPollStep
import com.biliscript.mobile.core.runQrLoginPolling
import com.biliscript.mobile.me.*
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import java.util.UUID
import javax.imageio.ImageIO
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class BiliAccountLoginTest {
    private val token = "sample%2C" + UUID.randomUUID()
    private val fields = "DedeUserID=42&SESSDATA=$token&bili_jct=" + UUID.randomUUID()
    private val scan = "https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key="
    private val passport = "https://passport.bilibili.com/crossDomain"

    private fun poll(code: Int, url: String? = null, cookies: BiliCredentials? = null): BiliScanResult =
        loginPoll(buildJsonObject {
            put("code", 0)
            putJsonObject("data") {
                put("code", code)
                url?.let { put("url", it) }
            }
        }, cookies)

    @Test fun onlyTheIssuedOfficialQrCanAdvanceToAccountVerification() {
        val key = UUID.randomUUID().toString()
        val url = "$scan$key&callback=close"
        val issued = loginQr("""{"code":0,"data":{"url":"$url","qrcode_key":"$key"}}""".asObject())
        assertEquals(key, issued.qrcodeKey)
        assertNull(QrGenerateResult.parse("$url&qrcode_key=$key", key))
        assertNull(QrGenerateResult.parse("$url&redirect=https://example.invalid/", key))
        assertNull(QrGenerateResult.parse(url, key.reversed()))
        assertNull(QrGenerateResult.parse(url.replace(".com/", ".com.invalid/"), key))
        assertSame(BiliScanResult.Waiting, poll(86101))
        assertSame(BiliScanResult.Scanned, poll(86090))
        assertSame(BiliScanResult.Expired, poll(86038))
        assertSame(BiliScanResult.Verification, loginPoll("""{"code":0,"status":2,"data":{"code":0}}""".asObject(), null))
        assertSame(BiliScanResult.Verification, poll(0))
        val confirmed = poll(0, "$passport?$fields") as BiliScanResult.Approved
        assertEquals(42L, confirmed.credentials.mid)
        assertTrue(confirmed.credentials.header().contains(token))
    }

    @Test fun aReplacedQrCannotCommitThePreviousLoginWhenItsResponseArrives() = runBlocking {
        val wake = Channel<Unit>(1)
        wake.send(Unit)
        var current = true
        var signedIn = false
        runQrLoginPolling(
            wakeSignal = wake, shouldContinue = { current },
            pollOnce = {
                current = false
                QrPollStep.Approved(checkNotNull(manualCredentials(fields.replace("&", "; "))))
            },
            onScanned = {}, onExpired = {}, onRiskVerification = { _, _ -> }, onApproved = { signedIn = true }
        )
        assertFalse(signedIn)
    }

    @Test fun conflictingFieldsAndOtherOriginsNeverCreateCredentials() {
        val header = fields.replace("&", "; ")
        val pasted = checkNotNull(manualCredentials("Cookie: $header"))
        assertTrue(pasted.header().contains(token))
        assertNull(manualCredentials("$header; DedeUserID=43"))
        assertNull(manualCredentials("$header\r\nX-Test: invalid"))
        assertNull(manualCredentials(header.substringBefore("bili_jct")))
        assertThrows(IllegalStateException::class.java) { poll(0, "https://passport.bilibili.com.invalid/?$fields") }
        assertThrows(IllegalStateException::class.java) { poll(0, "https://passport.bilibili.com@localhost/?$fields") }
        assertThrows(IllegalStateException::class.java) { poll(0, "http://passport.bilibili.com/?$fields") }
        assertThrows(IllegalStateException::class.java) { poll(0, "$passport?" + fields.replace("ID=42", "ID=43"), pasted) }
        assertSame(BiliScanResult.Expired, poll(86038, "$passport?$fields", pasted))
    }

    @Test fun riskChallengeAndManualFallbackStayReachableAtLargeType() {
        runDesktopComposeUiTest(width = 320, height = 730) {
            var status by mutableStateOf<QrLoginUiState>(QrLoginUiState.Expired)
            var action = ""
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT, ReaderPalette.FLYME, 130) {
                    BiliLoginPage(
                        accountState = AuthAccountState.Anonymous,
                        qrState = status,
                        onBack = {},
                        onRefreshQr = { status = QrLoginUiState.RiskVerification(null, "请通过官方网页登录完成验证。") },
                        onOpenRiskVerify = { action = "verify" },
                        onOpenOfficialWebLogin = { action = "official" },
                        onOpenManualCookie = { action = "manual" },
                        onRequestLogout = {},
                        webSubtitle = "在独立的 B 站官方登录页完成验证，关闭后清除临时网页数据",
                        manualSubtitle = "粘贴 SESSDATA、bili_jct 和 DedeUserID",
                        qrHint = null
                    )
                }
            }
            onNodeWithTag("auth_qr_expired_refresh_button").performClick()
            onNodeWithTag("auth_risk_verification_banner").assertIsDisplayed()
            onNodeWithTag("auth_risk_verify_url").assertDoesNotExist()
            val first = onNodeWithTag("auth_risk_verify_action").getUnclippedBoundsInRoot()
            val second = onNodeWithText("刷新二维码").getUnclippedBoundsInRoot()
            assertEquals(first.right - first.left, second.right - second.left)
            assertTrue(first.bottom <= second.top)
            assertTrue(ImageIO.write(onRoot().captureToImage().toAwtImage(), "png",
                File("build/bili-login-320-flyme-light-130.png")))
            onNodeWithTag("auth_risk_verify_action").performClick()
            runOnIdle { assertEquals("verify", action) }
            onNodeWithTag("auth_official_web_login_button").performScrollTo().performClick()
            runOnIdle { assertEquals("official", action) }
            onNodeWithTag("auth_manual_cookie_button").performScrollTo().performClick()
            runOnIdle { assertEquals("manual", action) }
        }
    }
}
