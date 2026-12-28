package com.biliscript.reader

import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.mobile.me.WatchHistoryCursor
import java.net.URI
import java.util.UUID
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class BiliAccountWorkerTest {
    private val api = "https://api.bilibili.com"
    private val credential = cookies("reader%2C" + UUID.randomUUID())

    private fun cookies(value: String) = mapOf(
        "DedeUserID" to "42",
        "SESSDATA" to value,
        "bili_jct" to UUID.randomUUID().toString(),
        "refresh_token" to UUID.randomUUID().toString()
    )

    private fun permit() = BiliPermit(checkNotNull(BiliCredentials.login(credential))) {}

    @Test fun onlyTheOriginalReadPurposeMayAttachTheAccount() {
        val loggedIn = checkNotNull(BiliCredentials.login(credential))
        val data = loggedIn.encode(AuthAccountState.Authenticated(42, "读者"))
        val (restored, profile) = checkNotNull(BiliCredentials.decode(data))
        assertEquals(42L, profile.mid)
        assertFalse(data.decodeToString().contains(credential.getValue("bili_jct")))
        assertFalse(data.decodeToString().contains(credential.getValue("refresh_token")))
        val grant = BiliPermit(restored) {}
        val history = "$api/x/web-interface/history/cursor?max=0"
        val subtitles = "$api/x/player/wbi/v2?bvid=BV1aA1111111"
        val header = checkNotNull(grant.cookieFor(history, "GET", BiliAccess.LIBRARY))
        assertTrue(header.contains(credential.getValue("SESSDATA")))
        assertFalse(header.contains("bili_jct"))
        assertNotNull(grant.cookieFor(subtitles, "GET", BiliAccess.VIDEO))
        assertNotNull(grant.cookieFor("$api/x/player/playurl?cid=7", "GET", BiliAccess.VIDEO))
        assertNotNull(grant.cookieFor("$api/pgc/player/web/playurl?cid=7", "GET", BiliAccess.VIDEO))
        assertNotNull(grant.cookieFor("$api/pugv/player/web/playurl?cid=7", "GET", BiliAccess.VIDEO))
        assertNull(grant.cookieFor("$api/x/player/playurl/other", "GET", BiliAccess.VIDEO))
        assertNull(grant.cookieFor("$api/x/player/playurl", "POST", BiliAccess.VIDEO))
        assertNull(grant.cookieFor("https://upos-test.bilivideo.com/audio.m4s", "GET", BiliAccess.VIDEO))
        assertNull(grant.cookieFor(history, "GET", BiliAccess.VIDEO))
        assertNull(grant.cookieFor(subtitles, "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history, "POST", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history.replace("https", "http"), "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history.replace(".com", ".com.example"), "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history.replace(".com", ".com:8443"), "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history.replace(".com", ".com@localhost"), "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor(history.replace("cursor", "%63ursor"), "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor("$api/x/v2/history/toview/del", "GET", BiliAccess.LIBRARY))
        assertNull(grant.cookieFor("https://i0.hdslb.com/bfs/archive/1.jpg", "GET", BiliAccess.VIDEO))
        assertNull(BiliCredentials.login(cookies("a;other=b")))
        assertNull(BiliCredentials.login(cookies("a\r\nHost: invalid")))
        assertNull(BiliCredentials.login(credential + ("DedeUserID" to "0")))
    }

    @Test fun transientErrorsKeepAccessButExpiryRiskAndLogoutBlockLateResponses() {
        val valid = permit()
        valid.inspect(503, "暂时不可用".encodeToByteArray())
        valid.inspect(200, """{"code":0,"data":{}}""".encodeToByteArray())
        valid.checkActive()
        assertThrows(IllegalStateException::class.java) {
            valid.inspect(200, """{"code":-101}""".encodeToByteArray())
        }
        assertEquals(BiliSuspension.EXPIRED, valid.suspension)
        val replaced = permit()
        assertThrows(IllegalStateException::class.java) {
            replaced.inspect(200, """{"code":0,"data":{"isLogin":true,"mid":43}}""".encodeToByteArray())
        }
        assertEquals(BiliSuspension.EXPIRED, replaced.suspension)
        val limited = permit()
        assertThrows(IllegalStateException::class.java) { limited.inspect(429, byteArrayOf()) }
        assertEquals(BiliSuspension.RISK, limited.suspension)
        val challenged = permit()
        assertThrows(IllegalStateException::class.java) {
            challenged.inspect(200, """{"code":0,"data":{"v_voucher":"pending"}}""".encodeToByteArray())
        }
        assertEquals(BiliSuspension.RISK, challenged.suspension)
        val previous = permit()
        previous.revoke(BiliSuspension.CLOSED)
        assertThrows(IllegalStateException::class.java) {
            previous.inspect(200, """{"code":0,"data":{"isLogin":true,"mid":42}}""".encodeToByteArray())
        }
        assertThrows(IllegalStateException::class.java) {
            previous.cookieFor("$api/x/web-interface/nav", "GET", BiliAccess.LIBRARY)
        }
        permit().checkActive()
    }

    @Test fun bundledWorkerLoadsFavoritesHistoryAndWatchLaterFromReadOnlyResponses() = runBlocking {
        val grant = permit()
        val server = LibraryServer(grant)
        val source = Replay(::asset, fixture = server::fetch) {}
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { dispatcher ->
            val reader = CoreReader(dispatcher, source, ::installPlatform)
            try {
                val library = BiliAccountLibrary(reader, grant)
                assertEquals("读者", library.profile().getOrThrow().uname)
                val folders = library.folders().getOrThrow()
                assertEquals(listOf("自建", "合集"), folders.map { it.title })
                val first = library.preview(folders.first()).getOrThrow().single()
                assertEquals("https://www.bilibili.com/video/BV1aA1111111", first.input)
                val keyword = "山'\"); / 100%"
                assertEquals(1, library.videos(folders.first(), 1, keyword).getOrThrow().page)
                assertEquals(keyword, java.net.URLDecoder.decode(server.search, Charsets.UTF_8))
                assertEquals("合集作者", library.preview(folders.last()).getOrThrow().single().author)
                assertEquals("稍后字幕", library.watchLater(1, 20, "字幕").getOrThrow().items.single().title)
                val page = library.history(null, 20).getOrThrow()
                assertEquals("https://www.bilibili.com/bangumi/play/ep78", page.items.single().input)
                assertEquals(WatchHistoryCursor(8, 32, "pgc"), page.cursor)
                assertFalse(library.history(page.cursor, 20).getOrThrow().hasMore)
                assertTrue(server.cursorRequested)
                assertTrue(source.idle)
                grant.revoke(BiliSuspension.CLOSED)
                assertTrue(library.folders().isFailure)
            } finally {
                reader.close()
            }
        }
    }

    private class LibraryPrompt(private val source: String, private val onRequest: () -> Unit = {}) {
        val requests = mutableListOf<String>()
        fun answer(url: String, payload: ByteArray?): String? {
            if (url != "https://service.test/v1/chat/completions") return null
            requests += checkNotNull(payload).decodeToString()
            if (requests.size == 1) {
                onRequest()
                return """
                    data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"list","type":"function","function":{"name":"query_bilibili_personal_library","arguments":"{\"source\":\"$source\",\"pageSize\":1}"}}]},"finish_reason":"tool_calls"}]}

                    data: [DONE]
                """.trimIndent() + "\n\n"
            }
            return """
                data: {"choices":[{"index":0,"delta":{"content":"已核对"},"finish_reason":"stop"}]}

                data: [DONE]
            """.trimIndent() + "\n\n"
        }
    }

    private suspend fun query(
        prompt: LibraryPrompt, video: Boolean, grant: BiliPermit?,
        current: () -> BiliPermit? = { grant }, onRead: () -> Unit = {}
    ): String {
        val permit = grant ?: permit()
        val server = LibraryServer(permit)
        val site = Replay(::asset, fixture = { url, body -> server.fetch(url, body).also { onRead() } }) {}
        val source = Replay(::asset, prompt::answer) {}
        Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { accountThread ->
            Executors.newSingleThreadExecutor().asCoroutineDispatcher().use { chatThread ->
                val account = CoreReader(accountThread, site, ::installPlatform)
                val reader = CoreReader(chatThread, source, ::installPlatform, if (video) null else TestChatArchive())
                try {
                    reader.accountLibrary = { current()?.let { BiliAccountLibrary(account, it) } }
                    val question = Turn("查询个人片单")
                    if (video) {
                        val track = reader.open().tracks.first()
                        assertTrue(reader.ask(question, track, 0) {})
                    } else {
                        assertTrue(reader.askGeneral("own-list", question) {})
                    }
                    assertEquals(2, prompt.requests.size)
                    assertFalse(prompt.requests.any { it.contains(credential.getValue("SESSDATA")) || it.contains("bili_jct") })
                    assertTrue(site.idle && source.idle)
                    return prompt.requests.last()
                } finally {
                    reader.close()
                    account.close()
                }
            }
        }
    }

    @Test fun generalAndVideoToolsUseOnlyTheCurrentLibraryWithoutExposingCredentials() = runBlocking {
        assertTrue(query(LibraryPrompt("watch_history"), false, permit()).contains("海风"))
        assertTrue(query(LibraryPrompt("watchlater"), true, permit()).contains("稍后字幕"))
        assertTrue(query(LibraryPrompt("folders"), false, permit()).contains("自建"))
        assertTrue(query(LibraryPrompt("watch_history"), false, null).contains("未登录"))
    }

    @Test fun anAccountChangeBeforeTheToolCallCannotLendTheNewIdentityToAnEarlierPrompt() = runBlocking {
        val previous = permit()
        val next = BiliPermit(checkNotNull(BiliCredentials.login(credential + ("DedeUserID" to "87")))) {}
        var active = previous
        val prompt = LibraryPrompt("watchlater") {
            previous.revoke(BiliSuspension.CLOSED)
            active = next
        }
        val followUp = query(prompt, false, next, current = { active })
        assertTrue(followUp.contains("账号已更换或退出"))
        assertFalse(followUp.contains("稍后字幕"))
    }

    @Test fun logoutDuringPersonalLookupRejectsTheLateResult() = runBlocking {
        val grant = permit()
        val next = query(LibraryPrompt("watch_history"), false, grant) { grant.revoke(BiliSuspension.CLOSED) }
        assertFalse(next.contains("海风"))
        assertTrue(next.contains("账号已更换或退出"))
    }

    private class LibraryServer(private val grant: BiliPermit) {
        var search = ""
        var cursorRequested = false

        fun fetch(url: String, body: ByteArray?): String {
            check(body == null && grant.cookieFor(url, "GET", BiliAccess.LIBRARY) != null)
            val address = URI(url)
            val data = when (address.path) {
                "/x/web-interface/nav" -> """{"isLogin":true,"mid":42,"uname":"读者"}"""
                "/x/v3/fav/folder/created/list-all" -> """{"list":[{"id":12,"title":"自建","media_count":1}]}"""
                "/x/v3/fav/folder/collected/list" -> """{"list":[{"id":23,"title":"合集","type":21,"media_count":1}]}"""
                "/x/v3/fav/resource/list" -> {
                    search = address.rawQuery.substringAfter("keyword=").substringBefore('&')
                    """{"medias":[{"bvid":"BV1aA1111111","title":"春山","upper":{"name":"作者"}}]}"""
                }
                "/x/space/fav/season/list" ->
                    """{"medias":[{"bvid":"BV1bB2222222","title":"海风","upper":{"name":"合集作者"}}]}"""
                "/x/v2/history/toview/web" ->
                    """{"list":[{"bvid":"BV1cC3333333","title":"稍后字幕"},{"bvid":"BV1dD4444444","title":"其他"}]}"""
                "/x/web-interface/history/cursor" -> {
                    cursorRequested = address.rawQuery.contains("max=8&view_at=32&business=pgc")
                    if (cursorRequested) """{"list":[]}"""
                    else """{"list":[{"title":"海风","history":{"business":"pgc","epid":78}}],
                        "cursor":{"max":8,"view_at":32,"business":"pgc"}}"""
                }
                else -> error("未声明的测试资源")
            }
            return """{"code":0,"data":$data}""".also { grant.inspect(200, it.encodeToByteArray()) }
        }
    }
}
