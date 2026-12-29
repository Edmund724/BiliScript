package com.biliscript.android

import android.content.Intent
import android.content.pm.ActivityInfo
import android.text.SpannableString
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BiliActionsTest {
    private fun send(text: String) = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, text)

    private fun selection(text: String) = Intent(Intent.ACTION_PROCESS_TEXT)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        .putExtra(Intent.EXTRA_PROCESS_TEXT, SpannableString(text))

    @Test
    fun onlySharedEntriesResolveToTheExternalTask() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val packages = context.packageManager
        val shared = send("av42").setPackage(context.packageName).resolveActivity(packages)
        val selected = selection("av42").setPackage(context.packageName).resolveActivity(packages)
        val desktop = packages.getLaunchIntentForPackage(context.packageName)!!.component!!
        assertEquals(ShareActivity::class.java.name, shared!!.className)
        assertEquals(shared, selected)
        assertEquals(MainActivity::class.java.name, desktop.className)
        val shareInfo = packages.getActivityInfo(shared, 0)
        val mainInfo = packages.getActivityInfo(desktop, 0)
        assertEquals(context.packageName + ".share", shareInfo.taskAffinity)
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, shareInfo.launchMode)
        assertEquals(0, shareInfo.flags and ActivityInfo.FLAG_EXCLUDE_FROM_RECENTS)
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, shareInfo.screenOrientation)
        assertEquals(context.packageName, mainInfo.taskAffinity)
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, mainInfo.screenOrientation)
    }

    @Test
    fun extractsReadingLinksFromShareCopyAndStyledSelections() {
        assertEquals("https://t.bilibili.com/112233445566778899", sharedReadingInput(send("动态 t.bilibili.com/112233445566778899。")))
        assertEquals("https://www.bilibili.com/opus/42", sharedReadingInput(selection("https://www.bilibili.com/opus/42")))
        assertEquals("https://www.bilibili.com/read/cv43", sharedReadingInput(send("专栏 www.bilibili.com/read/cv43")))
        assertNull(sharedReadingInput(send("https://t.bilibili.com.example.org/42")))
        assertEquals("https://b23.tv/abc", sharedReadingInput(send("【av42】-哔哩哔哩 https://b23.tv/abc。")))
        assertEquals("https://bili2233.cn/x", sharedReadingInput(selection("见 bili2233.cn/x，点开")))
        assertEquals("BV1mAam6tEL8", sharedReadingInput(selection("视频BV1mAam6tEL8在这里")))
        assertEquals("av42", sharedReadingInput(selection("试试 av42。")))
        assertEquals("https://www.bilibili.com/video/av42?p=2", sharedReadingInput(selection("av42?p=2")))
        assertEquals("https://m.bilibili.com/video/av42?p=3", sharedReadingInput(send("看 https://m.bilibili.com/video/av42?p=3")))
        assertEquals("https://www.bilibili.com/bangumi/play/ss1", sharedReadingInput(selection("番剧 www.bilibili.com/bangumi/play/ss1")))
        assertEquals("https://www.bilibili.com/cheese/play/ep8", sharedReadingInput(selection("课程 https://www.bilibili.com/cheese/play/ep8")))
    }

    @Test
    fun ignoresUnrelatedOrIncompleteIntents() {
        val nested = Intent(Intent.ACTION_VIEW).putExtra(Intent.EXTRA_TEXT, "av42")
        assertNull(sharedReadingInput(send("").putExtra(Intent.EXTRA_INTENT, nested)))
        assertNull(sharedReadingInput(send("").putExtra(Intent.EXTRA_TEXT, nested)))
        assertEquals("av42", sharedReadingInput(send("av42")
            .putExtra(Intent.EXTRA_INTENT, nested)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)))
        assertNull(sharedReadingInput(send("https://b23.tv.example.org/av42")))
        assertNull(sharedReadingInput(send("https://example.org/video/BV1mAam6tEL8")))
        assertNull(sharedReadingInput(send("av42").setType("text/html")))
        assertNull(sharedReadingInput(send("av42").setAction(Intent.ACTION_PROCESS_TEXT)))
        assertNull(sharedReadingInput(send("av42").setAction(Intent.ACTION_MAIN)))
    }

    @Test
    fun opensTheSelectedPageWithOptionalMillisecondProgress() {
        val clip = JSONObject("""{"aid":"12345678901","pageIndex":3}""")
        assertEquals("bilibili://video/12345678901?page=2", playbackUri(clip, null).toString())
        assertEquals("bilibili://video/12345678901?page=2&start_progress=8124", playbackUri(clip, 8.1236).toString())
        assertNull(playbackUri(clip, -1.0))
        assertNull(playbackUri(clip.put("pageIndex", 0), 0.0))
    }

    @Test
    fun usesResolvedEpisodeInsteadOfAidOrSeasonPage() {
        val clip = JSONObject("""{"aid":"42","pageIndex":3}""")
        clip.put("url", "https://www.bilibili.com/bangumi/play/ep123")
        assertEquals("bilibili://bangumi/play/ep123?start_progress=0", playbackUri(clip, 0.0).toString())
        clip.put("url", "https://www.bilibili.com/cheese/play/ep456")
        assertEquals("bilibili://cheese/play/ep456?start_progress=8500", playbackUri(clip, 8.5).toString())
    }
}
