package com.biliscript.android

import android.content.ComponentName
import android.content.pm.ActivityInfo
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BiliLibraryTest {
    @Test
    fun pickerIsPrivateAndRunsInItsOwnProcess() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val picker = ComponentName(context, BiliLibraryActivity::class.java)
        val info = context.packageManager.getActivityInfo(picker, 0)
        assertFalse(info.exported)
        assertEquals(context.packageName + ":bili_auth", info.processName)
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, info.screenOrientation)
    }

    @Test
    fun onlyOfficialEntriesAndLoginPagesCanLoad() {
        assertTrue(libraryPage(libraryEntry("watchlater")!!))
        assertTrue(libraryPage(libraryEntry("space")!!))
        assertNull(libraryEntry("https://example.org/"))
        assertTrue(libraryPage(Uri.parse("https://space.bilibili.com/42/favlist")))
        assertTrue(libraryPage(Uri.parse("https://passport.bilibili.com/login")))
        assertFalse(libraryPage(Uri.parse("https://www.bilibili.com/video/av42")))
        assertFalse(libraryPage(Uri.parse("http://space.bilibili.com/")))
        assertFalse(libraryPage(Uri.parse("https://space.bilibili.com.example.org/")))
        assertFalse(libraryPage(Uri.parse("https://space.bilibili.com@other.example/")))
        assertFalse(libraryPage(Uri.parse("bilibili://video/42")))
    }

    @Test
    fun selectionReturnsOnlyThePublicIdOfTheTappedVideo() {
        val video = Uri.parse("https://www.bilibili.com/video/BV1mAam6tEL8/?p=2&from=profile#part")
        assertEquals("BV1mAam6tEL8", librarySelection(video, true))
        assertNull(librarySelection(video, false))
        assertEquals("av42", librarySelection(Uri.parse("https://m.bilibili.com/video/av42"), true))
        assertEquals("av42", librarySelection(Uri.parse("https://www.bilibili.com/list/ml1?oid=42"), true))
        val later = Uri.parse("https://www.bilibili.com/list/watchlater?bvid=BV1mAam6tEL8&from=watchlater")
        assertEquals("BV1mAam6tEL8", librarySelection(later, true))
    }

    @Test
    fun untrustedUrlsAndExtraInputAreRejected() {
        assertNull(librarySelection(Uri.parse("https://www.bilibili.com.example.org/video/av42"), true))
        assertNull(librarySelection(Uri.parse("https://other@www.bilibili.com/video/av42"), true))
        assertNull(librarySelection(Uri.parse("http://www.bilibili.com/video/av42"), true))
        assertNull(librarySelection(Uri.parse("https://www.bilibili.com/video/av42/extra"), true))
        assertNull(librarySelection(Uri.parse("https://www.bilibili.com/list/watchlater?oid=42%26x"), true))
        assertNull(librarySelection(Uri.parse("https://www.bilibili.com/login?next=/video/av42"), true))
    }
}
