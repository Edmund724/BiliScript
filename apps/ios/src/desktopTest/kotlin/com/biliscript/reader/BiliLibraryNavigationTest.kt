package com.biliscript.reader

import org.junit.Assert.*
import org.junit.Test

class BiliLibraryNavigationTest {
    private val history = LibraryPage.HISTORY.official
    private val space = LibraryPage.FAVORITES.official
    private val later = LibraryPage.LATER.official
    private val direct = "https://www.bilibili.com/video/BV1qW4y1a7fU?p=2"
    private val playlist = "https://www.bilibili.com/list/watchlater?bvid=BV1qW4y1a7fU&p=2&from=history#top"
    private val media = "https://m.bilibili.com/medialist/play/ml1/av42"
    private val routes = BiliLibraryNavigation(
        mapOf(playlist to direct, direct to direct, media to "https://www.bilibili.com/video/av42")::get
    )

    private fun click(
        url: String, source: String = history, mainSource: Boolean = true, mainTarget: Boolean? = true,
        activated: Boolean = true, method: String = "GET"
    ) = routes.route(url, method, source, mainSource, mainTarget, activated)

    @Test fun anonymousEntryAndOfficialAccountPagesStayInTheTemporaryBrowser() {
        assertSame(LibraryRoute.Allow, routes.route(history, "GET", null, true, true, false))
        assertTrue(routes.acceptsDocument(space))
        assertTrue(routes.acceptsDocument(later))
        assertTrue(routes.acceptsDocument("https://m.bilibili.com/history/"))
        assertTrue(routes.acceptsDocument("https://space.bilibili.com/42/favlist"))
        assertTrue(routes.acceptsDocument("https://account.bilibili.com/"))
        assertSame(LibraryRoute.Allow, click("https://passport.bilibili.com/h5-app/passport/login", method = "POST"))
        assertSame(LibraryRoute.Cancel, click(history, method = "POST"))
        assertSame(LibraryRoute.Cancel, click(space, mainTarget = null))
    }

    @Test fun selectedPlaylistResultUsesOnlyTheNormalizedLinkAndClosesOnce() {
        assertEquals(LibraryRoute.Selected(direct), click(playlist, source = later, mainTarget = null))
        assertSame(LibraryRoute.Cancel, click(direct))
        assertFalse(routes.acceptsDocument(later))
    }

    @Test fun mobileVideoFromFavoritesReturnsToTheReader() {
        assertEquals(LibraryRoute.Selected("https://www.bilibili.com/video/av42"), click(media, source = space))
    }

    @Test fun videoSelectionRequiresAnExplicitLinkInTheMainLibraryPage() {
        assertSame(LibraryRoute.Cancel, click(direct, activated = false))
        assertSame(LibraryRoute.Cancel, click(direct, method = "POST"))
        assertSame(LibraryRoute.Cancel, click(direct, mainTarget = false))
        assertSame(LibraryRoute.Cancel, click(direct, mainSource = false, mainTarget = null))
        assertSame(LibraryRoute.Cancel, click(direct, source = "https://www.bilibili.com.invalid/"))
        assertSame(LibraryRoute.Cancel, click(direct, source = "https://passport.bilibili.com/"))
        assertSame(LibraryRoute.Cancel, click("https://www.bilibili.com/video/av0?p=-1"))
        assertFalse(routes.acceptsDocument(direct))
        assertEquals(LibraryRoute.Selected(direct), click(direct))
    }

    @Test fun untrustedTargetsNeverReachTheVideoLinkExtractor() {
        val browser = BiliLibraryNavigation { error("禁止解析非片单视频链接") }
        fun blocked(url: String) {
            assertFalse(browser.acceptsDocument(url))
            assertSame(LibraryRoute.Cancel, browser.route(url, "GET", history, true, true, true))
        }
        blocked("http://www.bilibili.com/video/av42")
        blocked("https://www.bilibili.com.invalid/video/av42")
        blocked("https://space.bilibili.com@www.bilibili.com/video/av42")
        blocked("https://www.bilibili.com:443/video/av42")
        blocked("https://www.bilibili.com:/video/av42")
        blocked("https://www.bilibili.com/login?next=/video/av42")
        blocked("https://www.bilibili.com/festival/page?aid=42")
        blocked("https://api.bilibili.com/x/player/v2")
        blocked("bilibili://video/42")
        blocked("javascript:void(0)")
        blocked("file:///tmp/video/av42")
    }

    @Test fun delayedClicksAndRedirectsAfterClosingAreIgnored() {
        routes.close()
        assertFalse(routes.acceptsDocument(history))
        assertSame(LibraryRoute.Cancel, click(history))
        assertSame(LibraryRoute.Cancel, click(direct))
    }
}
