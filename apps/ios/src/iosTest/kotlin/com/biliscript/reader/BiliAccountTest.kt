@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.me.QrGenerateResult
import platform.Foundation.*
import kotlin.test.*

class BiliAccountTest {
    @Test
    fun loginRejectsThirdPartyMainFramesAndNonHttpsNavigation() {
        assertTrue(isBiliLoginPage(NSURL.URLWithString("https://passport.bilibili.com/h5-app/passport/login")))
        assertTrue(isBiliLoginPage(NSURL.URLWithString("https://account.bilibili.com/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("https://passport.bilibili.com.evil.invalid/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("https://passport.bilibili.com@localhost/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("https://guest@passport.bilibili.com/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("https://passport.bilibili.com:8443/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("http://passport.bilibili.com/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("file:///private/")))
        assertFalse(isBiliLoginPage(NSURL.URLWithString("biliscript://auth")))
    }

    @Test
    fun loginUsesOnlyUnambiguousFirstPartyCookiesAtTheRoot() {
        val token = "sample%2C" + NSUUID().UUIDString
        val login = listOf(
            cookie("SESSDATA", token),
            cookie("DedeUserID", "42"),
            cookie("bili_jct", NSUUID().UUIDString)
        )
        val account = assertNotNull(webCredentials(login))
        assertEquals(42L, account.mid)
        assertTrue(account.header().contains(token))
        assertFalse(account.header().contains("bili_jct"))
        assertNull(webCredentials(login.drop(1) + cookie("SESSDATA", token, domain = "other.invalid")))
        assertNull(webCredentials(login.drop(1) + cookie("SESSDATA", token, path = "/another")))
        assertNull(webCredentials(login + cookie("DedeUserID", "43", domain = "api.bilibili.com")))
    }

    @Test
    fun rendersOnlyTheIssuedQrWithoutAWebRequest() {
        val key = NSUUID().UUIDString
        val code = checkNotNull(QrGenerateResult.parse(
            "https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=$key", key
        ))
        val bitmap = loginQrBitmap(code)
        assertEquals(bitmap.width, bitmap.height)
        assertTrue(bitmap.width > 204)
    }

    private fun cookie(name: String, value: String, domain: String = ".bilibili.com", path: String = "/") =
        checkNotNull(NSHTTPCookie.cookieWithProperties(mapOf<Any?, Any>(
            NSHTTPCookieName to name, NSHTTPCookieValue to value, NSHTTPCookieDomain to domain, NSHTTPCookiePath to path
        )))
}
