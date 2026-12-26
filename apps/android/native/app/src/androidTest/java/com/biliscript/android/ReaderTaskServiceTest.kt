package com.biliscript.android

import android.app.Activity
import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleCallback
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import okhttp3.Call
import okio.Pipe
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val AUDIO = "BV1mAam6tEL8"
private const val AUDIO_KEY = "bilibili|$AUDIO|101"
private const val VIDEO = "BV1mAam6tEL9"
private const val VIDEO_KEY = "bilibili|$VIDEO|102"

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 34)
class ReaderTaskServiceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as ReaderApplication
    private val manager = app.getSystemService(NotificationManager::class.java)!!
    private val audio = AsrServer().apply { pauseHost = "upos-b.bilivideo.com" }
    private val firstUpload = AtomicBoolean(true)
    private val background = CountDownLatch(1)
    private val locked = CountDownLatch(1)
    private val stream = Pipe(4096)
    private val client = audio.client.newBuilder().apply {
        interceptors().add(0) { chain ->
            val request = chain.request()
            when {
                request.url.host == "asr.cloud.tencent.com" -> {
                    val gate = if (firstUpload.getAndSet(false)) background else locked
                    check(gate.await(30, TimeUnit.SECONDS))
                    chain.proceed(request)
                }
                request.url.host == "service.test" -> stream.chatStream(request)
                request.url.encodedPath == "/x/web-interface/view" && request.url.queryParameter("bvid") == VIDEO -> request.reply(200, """
                    {"code":0,"data":{"aid":43,"bvid":"$VIDEO","title":"访谈","owner":{"name":"作者"},
                      "pages":[{"page":1,"cid":102,"duration":60}]}}
                """.toByteArray())
                request.url.encodedPath in listOf("/x/player/wbi/v2", "/x/player/v2") &&
                    request.url.queryParameter("cid") == "102" -> request.reply(200, """
                    {"code":0,"data":{"subtitle":{"subtitles":[
                      {"id":1,"lan":"zh-CN","subtitle_url":"//aisubtitle.hdslb.com/zh"}]}}}
                """.toByteArray())
                else -> chain.proceed(request)
            }
        }
    }.build()

    private fun exercise(mode: String, verify: suspend ReaderHost.() -> Unit) = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("readerService") == mode)
        if (mode != "asr") assertEquals(mode != "denied", manager.areNotificationsEnabled())
        val original = manager.activeNotifications.map { it.key }.toSet()
        val database = "service-${UUID.randomUUID()}.db"
        val host = ReaderHost(app, NativeStorage(app, database), NativeHttp(client), keepAlive = app.keepAlive)
        try {
            withTimeout(if (mode == "asr") 180_000 else 30_000) { host.withApplicationReader(verify) }
        } finally {
            background.countDown()
            locked.countDown()
            stream.cancel()
            host.close()
            manager.activeNotifications.filterNot { it.key in original }.forEach { manager.cancel(it.tag, it.id) }
            app.deleteDatabase(database)
            KeyStore.getInstance("AndroidKeyStore").apply {
                load(null)
                if (containsAlias(database)) deleteEntry(database)
            }
        }
    }

    private suspend fun ReaderHost.withApplicationReader(verify: suspend ReaderHost.() -> Unit) {
        // 插件从 Application 取只读宿主。临时注入真实宿主，避免 WebView 回跳时访问公网和用户数据库。
        val field = ReaderApplication::class.java.getDeclaredField("reader\$delegate").apply { isAccessible = true }
        val original = field.get(app)
        try {
            field.set(app, lazyOf(this))
            check(app.reader === this)
            verify()
        } finally {
            field.set(app, original)
        }
    }

    private suspend fun <T> inActivity(type: Class<out ComponentActivity>, run: suspend (Activity) -> T): T {
        val activity = instrumentation.startActivitySync(Intent(app, type).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            return run(activity)
        } finally {
            val automatic = Settings.Global.getInt(app.contentResolver, Settings.Global.ALWAYS_FINISH_ACTIVITIES, 0) == 1
            instrumentation.runOnMainSync {
                if (automatic) activity.moveTaskToBack(true) else activity.finish()
            }
            awaitCondition { activity.isDestroyed }
        }
    }

    private suspend fun awaitCondition(ready: suspend () -> Boolean) {
        while (!ready()) {
            instrumentation.waitForIdleSync()
            yield()
        }
    }

    private fun shell(command: String): String {
        val fd = instrumentation.uiAutomation.executeShellCommand(command)
        return ParcelFileDescriptor.AutoCloseInputStream(fd).bufferedReader().use { it.readText().trim() }
    }

    private suspend fun moveToBackground(activity: Activity) {
        val stopped = CompletableDeferred<Unit>()
        val monitor = ActivityLifecycleMonitorRegistry.getInstance()
        val callback = ActivityLifecycleCallback { target, stage ->
            if (target === activity && stage == Stage.STOPPED) stopped.complete(Unit)
        }
        monitor.addLifecycleCallback(callback)
        try {
            instrumentation.runOnMainSync { check(activity.moveTaskToBack(true)) }
            stopped.await()
        } finally {
            monitor.removeLifecycleCallback(callback)
        }
    }

    private suspend fun withScreenLocked(verify: suspend () -> Unit) {
        val power = checkNotNull(app.getSystemService(PowerManager::class.java))
        val keyguard = checkNotNull(app.getSystemService(KeyguardManager::class.java))
        check(power.isInteractive && !keyguard.isKeyguardLocked && !keyguard.isDeviceSecure) {
            "请使用已亮屏、已解锁且仅设滑动锁屏的专用测试机。"
        }
        val disabled = shell("locksettings get-disabled").toBooleanStrict()
        try {
            if (disabled) shell("locksettings set-disabled false")
            shell("input keyevent KEYCODE_SLEEP")
            withTimeout(10_000) { awaitCondition { !power.isInteractive && keyguard.isKeyguardLocked } }
            verify()
            assertFalse(power.isInteractive)
            assertTrue(keyguard.isKeyguardLocked)
        } finally {
            shell("input keyevent KEYCODE_WAKEUP")
            shell("wm dismiss-keyguard")
            if (disabled) shell("locksettings set-disabled true")
            assertEquals(disabled, shell("locksettings get-disabled").toBooleanStrict())
        }
        awaitCondition { power.isInteractive && !keyguard.isKeyguardLocked }
    }

    @Test
    fun longTranscriptionFinishesWhileBackgroundedAndLocked() = exercise("asr") {
        audio.pauseHost = null
        audio.seconds = 601
        inActivity(MainActivity::class.java) { activity ->
            configureAsr()
            assertEquals(AUDIO_KEY, open(AUDIO).clipKey)
            dispatch("startTask", JSONArray("""[{"kind":"asr","providerId":"tencent","clipKey":"$AUDIO_KEY","requestId":"long"}]"""))
            awaitCondition { service()?.foreground == true }
            moveToBackground(activity)
            background.countDown()
            subscribe(AUDIO_KEY).first { it.payload.has("preview") }
            assertEquals(1, audio.uploads.size)
            assertTrue(service()?.foreground == true)
            withScreenLocked {
                coroutineScope {
                    val terminal = async(start = CoroutineStart.UNDISPATCHED) {
                        events.first { it.requestId == "long" && it.type != "progress" }
                    }
                    locked.countDown()
                    assertEquals("asr-ready", terminal.await().type)
                }
                awaitCondition { service() == null }
                assertEquals(601.6, audio.uploads.sum(), 0.001)
                val body = JSONObject(loadSubtitles(AUDIO_KEY)).getJSONArray("body")
                assertEquals(601.6, body.getJSONObject(body.length() - 1).getDouble("to"), 0.002)
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun service() = app.getSystemService(ActivityManager::class.java)!!.getRunningServices(Int.MAX_VALUE)
        .singleOrNull { it.service.className == ReaderTaskService::class.java.name }

    private suspend fun notification(title: String): Notification {
        fun find() = manager.activeNotifications.map { it.notification }.singleOrNull {
            it.extras.getCharSequence(Notification.EXTRA_TITLE).toString().startsWith(title)
        }
        awaitCondition { find() != null }
        return checkNotNull(find())
    }

    private fun hasAudioFile() = app.cacheDir.list()!!.any { it.startsWith("biliscript-audio-") && it.endsWith(".m4s") }

    private suspend fun ReaderHost.verifyAudioStopped(call: Call) {
        state.first { it?.clipKey == AUDIO_KEY &&
            JSONObject(it.json).getJSONObject("snapshot").getJSONArray("activeTasks").length() == 0 }
        assertTrue(call.isCanceled())
        assertFalse(hasAudioFile())
    }

    private suspend fun ReaderHost.startAudio(): Call {
        configureAsr()
        assertEquals(AUDIO_KEY, open(AUDIO).clipKey)
        dispatch("startTask", JSONArray("""[{"kind":"asr","clipKey":"$AUDIO_KEY","requestId":"chat-1"}]"""))
        val call = audio.paused.await()
        assertTrue(call.request().header("Range")?.startsWith("bytes=0-") == true)
        awaitCondition { service()?.foreground == true }
        return call
    }

    private suspend fun ReaderHost.startChat() {
        configureAi()
        assertEquals(VIDEO_KEY, open(VIDEO).clipKey)
        dispatch("startTask", JSONArray().put(chat(VIDEO_KEY)))
        awaitCondition {
            val snapshot = JSONObject(subscribe(VIDEO_KEY).first().json).getJSONObject("snapshot")
            snapshot.getJSONArray("activeTasks").getJSONObject(0).optString("partialText") == "部分回答"
        }
        assertTrue(service()?.foreground == true)
    }

    private suspend fun finishChat() {
        stream.sink.buffer().use { it.writeUtf8(sse("，已完成") + CHAT_DONE) }
        awaitCondition { service() == null }
    }

    private suspend fun ReaderHost.originalChat() = JSONObject(dispatch("loadConversation", JSONArray().put("conv-1")))

    private suspend fun ReaderHost.saveNewerChat() {
        assertEquals(VIDEO_KEY, open(VIDEO).clipKey)
        val newer = originalChat().put("id", "conv-2")
        newer.put("updatedAt", newer.getLong("updatedAt") + 1)
        newer.getJSONArray("messages").getJSONObject(1).put("content", "另一段回答")
        dispatch("saveConversation", JSONArray().put(newer))
        assertEquals("conv-2", JSONObject(open(VIDEO).json).getJSONObject("snapshot").getString("conversationId"))
    }

    private suspend fun ReaderHost.verifyChat(restored: ReaderEvent, latest: String) {
        assertEquals(VIDEO_KEY, restored.clipKey)
        assertEquals(latest, JSONObject(restored.json).getJSONObject("snapshot").getString("conversationId"))
        assertEquals("部分回答，已完成", originalChat().getJSONArray("messages").getJSONObject(1).getString("content"))
    }

    private suspend fun verifyNativeReader(activity: MainActivity) {
        awaitCondition {
            activity.activeTitle.value == "访谈" &&
                activity.activeConversationText.value.contains("部分回答，已完成")
        }
    }

    private suspend fun openNotification(notification: Notification) {
        val launch = CompletableDeferred<MainActivity>()
        val monitor = ActivityLifecycleMonitorRegistry.getInstance()
        val callback = ActivityLifecycleCallback { activity, stage ->
            if (activity is MainActivity && stage == Stage.RESUMED) launch.complete(activity)
        }
        inActivity(ShareActivity::class.java) {
            monitor.addLifecycleCallback(callback)
            try {
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_IF_VISIBLE
                } else {
                    @Suppress("DEPRECATION")
                    ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                }
                val options = ActivityOptions.makeBasic().setPendingIntentBackgroundActivityStartMode(mode)
                notification.contentIntent.send(app, 0, null, null, null, null, options.toBundle())
                val activity = launch.await()
                try {
                    verifyNativeReader(activity)
                } finally {
                    instrumentation.runOnMainSync { activity.finish() }
                    awaitCondition { activity.isDestroyed }
                }
            } finally {
                monitor.removeLifecycleCallback(callback)
            }
        }
    }

    @Test
    fun cancellingAudioLeavesOtherChatRunningAndCompletionRestoresItsClip() = exercise("granted") {
        val call = inActivity(MainActivity::class.java) {
            val download = startAudio()
            startChat()
            download
        }
        val cancel = notification("语音转写 · 长音轨").actions.single()
        assertEquals("取消", cancel.title.toString())
        assertNotEquals(cancel.actionIntent, notification("视频对话 · 访谈").actions.single().actionIntent)
        cancel.actionIntent.send()
        assertEquals(AUDIO_KEY, open(AUDIO).clipKey)
        verifyAudioStopped(call)
        assertTrue(service()?.foreground == true)
        assertEquals("[]", dispatch("listConversations", JSONArray()))
        assertEquals(0, JSONObject(loadSubtitles(AUDIO_KEY)).getJSONArray("body").length())
        finishChat()
        val completion = notification("视频对话已完成")
        saveNewerChat()
        assertEquals(AUDIO_KEY, open(AUDIO).clipKey)
        openNotification(completion)
        verifyChat(checkNotNull(state.value), "conv-2")
    }

    @Test
    fun deniedPermissionStillPersistsAfterActivityDestruction() = exercise("denied") {
        inActivity(MainActivity::class.java) { startChat() }
        finishChat()
        verifyChat(open(VIDEO), "conv-1")
    }

    @Test
    @SdkSuppress(minSdkVersion = 35)
    fun systemTimeoutStopsDownloadAndService() = exercise("timeout") {
        val call = inActivity(MainActivity::class.java) { startAudio() }
        notification("语音转写已达到系统后台运行时限")
        verifyAudioStopped(call)
        awaitCondition { service() == null }
    }
}
