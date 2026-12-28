package com.biliscript.reader

import com.biliscript.mobile.core.*
import com.biliscript.mobile.widgets.NativeCardsData
import com.biliscript.mobile.widgets.NativeFlashCard
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileCoreTest {
    @Test
    fun officialHttpsUrlValidationRejectsSpoofingAndControlChars() {
        assertTrue(isBiliOfficialHttpsUrl("https://passport.bilibili.com/h5-app/passport/risk?token=abc"))
        assertTrue(isBiliOfficialHttpsUrl("https://bilibili.com/"))
        assertTrue(isBiliOfficialHttpsUrl("https://passport.biligame.com/x/passport-login/web/crossDomain"))
        assertFalse(isBiliOfficialHttpsUrl("""https://evil.com\@bilibili.com"""))
        assertFalse(isBiliOfficialHttpsUrl("https://user:pass@bilibili.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://bilibili.com:8443/"))
        assertFalse(isBiliOfficialHttpsUrl("http://bilibili.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://bilibili.com.evil.com/"))
        assertFalse(isBiliOfficialHttpsUrl("https://passport.bilibili.com/\r\nfoo"))
        assertFalse(isBiliOfficialHttpsUrl(null))
        assertFalse(isBiliOfficialHttpsUrl("   "))
    }

    @Test
    fun encodedQueryAndCookieParsingPreservePercentEncoding() {
        val params = parseBiliEncodedQueryParams(
            "https://passport.bilibili.com/x/crossDomain?SESSDATA=abc%2C123&DedeUserID=42#frag"
        )
        assertEquals("abc%2C123", params["SESSDATA"])
        assertEquals("42", params["DedeUserID"])

        val fromHeader = parseBiliCookieHeader("Cookie: SESSDATA=abc%2C123; bili_jct=xyz; DedeUserID=42")
        assertEquals("abc%2C123", fromHeader["SESSDATA"])
        assertEquals("xyz", fromHeader["bili_jct"])

        val fromSetCookie = parseBiliSetCookieHeaders(
            listOf("SESSDATA=abc%2C123; Path=/; HttpOnly", "DedeUserID=42; Domain=.bilibili.com")
        )
        assertEquals("abc%2C123", fromSetCookie["SESSDATA"])
        assertEquals("42", fromSetCookie["DedeUserID"])
    }

    @Test
    fun libraryPolicyClassifiesOfficialEntriesAndRejectsSpoofedHosts() {
        assertEquals("https://www.bilibili.com/watchlater/", BiliLibraryPage.fromKey("watchlater")?.official)
        assertNull(BiliLibraryPage.fromKey("evil"))
        assertTrue(isBiliLibraryDocumentUrl("https://space.bilibili.com/42/favlist"))
        assertTrue(isBiliLibraryDocumentUrl("https://passport.bilibili.com/login"))
        assertEquals(BiliLibraryDestination.VIDEO, classifyBiliLibraryUrl("https://www.bilibili.com/video/BV1mAam6tEL8"))
        assertFalse(isBiliLibraryDocumentUrl("https://www.bilibili.com/video/av42"))
        assertFalse(isBiliLibraryDocumentUrl("https://space.bilibili.com.example.org/"))
        assertTrue(isBiliLoginAllowedUrl("https://passport.biligame.com/login"))
        assertFalse(isBiliLoginAllowedUrl("http://passport.bilibili.com/login"))
    }

    @Test
    fun settingsSearchStrictParserRejectsBadCapabilityAndVersion() {
        val valid = """
            {
              "version": 1,
              "items": [
                {
                  "id": "appearance.theme",
                  "title": "主题模式",
                  "aliases": ["深色"],
                  "path": ["外观"],
                  "platforms": { "ios": { "section": "appearance" } }
                }
              ]
            }
        """.trimIndent()
        val parsed = parseSettingsSearchIndexStrict(valid)
        assertEquals(1, parsed.version)
        assertEquals(1, parsed.items.size)

        val badCapability = valid.replace(""""section": "appearance"""", """"section": "appearance", "capability": "unknown"""")
        assertTrue(runCatching { parseSettingsSearchIndexStrict(badCapability) }.isFailure)

        val badVersion = valid.replace(""""version": 1""", """"version": 2""")
        assertTrue(runCatching { parseSettingsSearchIndexStrict(badVersion) }.isFailure)
    }

    @Test
    fun sambertSessionAssemblesChunksAndGuardsTaskIdAndLimits() {
        val session = SambertSpeechSession("""{"header":{"task_id":"t-1"}}""", maxBytes = 8)
        assertTrue(session.append(byteArrayOf(1, 2, 3)))
        assertTrue(session.append(byteArrayOf(4, 5)))
        assertFalse(session.append(byteArrayOf(6, 7, 8, 9)))
        assertEquals(SambertEvent.InvalidProtocol, session.onMessage("""{"header":{"task_id":"other","event":"task-finished"}}"""))
        assertEquals(SambertEvent.TaskFailed, session.onMessage("""{"header":{"task_id":"t-1","event":"task-failed"}}"""))
        assertEquals(SambertEvent.Continue, session.onMessage("""{"header":{"task_id":"t-1","event":"result-generated"}}"""))
        val finished = session.onMessage("""{"header":{"task_id":"t-1","event":"task-finished"}}""") as SambertEvent.Finished
        assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), finished.audio)
    }

    @Test
    fun providerRulesAndTencentCredentialCodecRoundTrip() {
        assertNull(validateHttpsBaseUrl("https://api.deepseek.com/v1"))
        assertNotNull(validateHttpsBaseUrl("http://localhost:8080/v1"))
        assertNotNull(validateHttpsBaseUrl("https://api.example.com/v1?token=1"))
        assertNotNull(validateHttpsBaseUrl("https://user:pass@api.example.com/v1"))
        assertTrue(isTencentAsrProvider(null, null, null, "https://asr.cloud.tencent.com/asr/flash/v1"))

        val packed = encodeTencentCredentialsJson(" AKID ", " SEC ", " 12500001 ")
        val decoded = decodeTencentCredentialsJson(packed)
        assertEquals(TencentCredentialFields("AKID", "SEC", "12500001"), decoded)
    }

    @Test
    fun playbackUrlsWidgetsAndUtf8IncompleteTailWorkAcrossEdgeCases() {
        assertEquals(
            "https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=15",
            buildBilibiliPlaybackUrl("https://www.bilibili.com/video/BV1xx411c7mD/", "BV1xx411c7mD", 0L, 2, 15.9)
        )
        assertEquals(
            "https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=9",
            appendPlaybackTimestamp("https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm=1#top", 9.4)
        )

        val encodedCards = encodeNativeCardsJson(
            NativeCardsData(title = "T", cards = listOf(NativeFlashCard(id = "c1", front = "Q", back = "A")))
        )
        assertTrue(encodedCards.contains(""""front":"Q""""))
        assertEquals(
            AnkiExportPayload("cards.tsv", "Q\tA"),
            decodeAnkiExportPayload("""{"filename":"cards.tsv","content":"Q\tA"}""")
        )

        val emoji = "😀".encodeToByteArray()
        assertEquals(0, emoji.utf8IncompleteTail())
        assertEquals(3, emoji.copyOf(3).utf8IncompleteTail())
        assertEquals(0, byteArrayOf(0xe0.toByte(), 0x80.toByte()).utf8IncompleteTail())
    }
}
