package com.biliscript.android

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

@CapacitorPlugin(name = "BiliReader")
class BiliReaderPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var application: ReaderApplication
    private val reader get() = application.reader
    private lateinit var notifications: ActivityResultLauncher<String>
    private var requestedNotifications = false
    private var pendingLaunch: JSObject? = JSObject()
    private val reopening = AtomicReference<OpenedVideo?>()
    @Volatile private var opened: OpenedVideo? = null
    private var clipKey = ""
    private val visible = MutableStateFlow(false)
    private val observer = Any()
    private var subscription: Job? = null
    private val frames = ReaderFrames(main) { notifyListeners("readerEvent", it) }

    override fun load() {
        application = activity.application as ReaderApplication
        val initialSource = source(activity.intent)
        activity.savedStateRegistry.registerSavedStateProvider(STATE) { saveReader(initialSource) }
        notifications = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) application.keepAlive.refreshNotifications()
        }
        activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (hasListeners("back")) notifyListeners("back", JSObject()) else activity.finish()
            }
        })
    }

    private fun source(intent: Intent) = if (activity is ShareActivity) sharedVideo(intent) else intent.identifier

    private fun saveReader(source: String?): Bundle {
        val saved = Bundle()
        saved.putString("source", source)
        val video = opened?.takeIf { it.key == clipKey } ?: return saved
        saved.putString("input", video.url)
        saved.putString("clipKey", video.key)
        reader.activeTask(video.key)?.let { (kind, conversationId) ->
            saved.putString("kind", kind)
            saved.putString("conversationId", conversationId)
        }
        return saved
    }

    override fun handleOnNewIntent(intent: Intent) {
        // Capacitor 重建时先转发原始 Intent，随后才可能收到新的分享或通知。
        val saved = activity.savedStateRegistry.consumeRestoredStateForKey(STATE)
        val incoming = source(intent)
        val repeated = saved != null && saved.getString("source") == incoming
        val restored = saved?.takeIf { it.containsKey("clipKey") }?.let {
            JSObject().put("input", it.getString("input")).put("clipKey", it.getString("clipKey"))
                .put("kind", it.getString("kind")).put("conversationId", it.getString("conversationId"))
        }
        pendingLaunch = when {
            activity is ShareActivity -> {
                activity.intent = intent
                val target = restored?.takeIf { repeated } ?: JSObject().put("input", incoming.orEmpty())
                target.put("external", true)
            }
            repeated -> restored ?: return
            else -> taskLaunch(intent) ?: restored ?: return
        }
        opened = null
        clipKey = ""
        subscribe()
    }

    private fun taskLaunch(intent: Intent): JSObject? {
        if (intent.action != OPEN_READER_TASK || intent.component?.className != READER_TASK_ACTIVITY ||
            intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        val input = intent.getStringExtra("input") ?: return null
        val key = intent.getStringExtra("clipKey") ?: return null
        val kind = intent.getStringExtra("kind") ?: return null
        if (input.isBlank() || key.isBlank() || kind !in longTasks) return null
        activity.intent = Intent(activity, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
        val launch = JSObject().put("input", input).put("clipKey", key).put("kind", kind)
        if (kind == "chat") launch.put("conversationId", intent.getStringExtra("conversationId"))
        return launch
    }

    private fun requestNotifications() {
        if (Build.VERSION.SDK_INT < 33 || !visible.value || requestedNotifications) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED ||
            activity.shouldShowRequestPermissionRationale(permission)) return
        requestedNotifications = true
        notifications.launch(permission)
    }

    @PluginMethod
    fun pickVideo(call: PluginCall) {
        val entry = libraryEntry(call.getString("page"))
            ?: return call.reject("找不到官方片单，请返回首页重试。")
        main.post {
            val intent = Intent(activity, BiliLibraryActivity::class.java).setData(entry)
            startActivityForResult(call, intent, "videoPicked")
        }
    }

    @ActivityCallback
    private fun videoPicked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val response = JSObject()
        if (result.resultCode == Activity.RESULT_OK) {
            val id = result.data?.getStringExtra("video")?.takeIf(libraryVideoId::matches)
                ?: return call.reject("无法识别视频编号，请重新选择视频。")
            response.put("video", id)
        }
        call.resolve(response)
    }

    @PluginMethod
    fun play(call: PluginCall) {
        val current = reader.state.value
        if (current == null || current.clipKey != call.getString("clipKey")) {
            return call.reject("视频已切换，请重新打开视频。")
        }
        val clip = JSONObject(current.json).getJSONObject("snapshot").getJSONObject("clip")
        val uri = playbackUri(clip, call.getDouble("seconds"))
        main.post {
            when {
                !visible.value || clipKey != current.clipKey -> call.reject("视频已切换，请重新打开视频。")
                uri == null -> call.reject("无法定位视频，请重新打开视频后再试。")
                !activity.openPlayer(uri) -> call.reject("未找到可用的 B 站客户端，请安装或更新哔哩哔哩后重试。")
                else -> call.resolve()
            }
        }
    }

    private suspend fun open(args: JSONArray): JSONObject {
        val target = reopening.getAndSet(null)?.takeIf { it.url == args.opt(0) }
        visible.first { it }
        return application.navigation.withLock {
            withContext(NonCancellable + Dispatchers.Default) {
                fun JSONObject.clipUrl() = getJSONObject("snapshot").getJSONObject("clip").getString("url")
                val cached = reader.state.value?.takeIf { it.clipKey == target?.key }
                    ?.let { JSONObject(it.json) }?.takeIf { it.clipUrl() == target?.url }
                val event = cached ?: JSONObject(reader.dispatch("open", args))
                opened = OpenedVideo(event.getString("clipKey"), event.clipUrl())
                event
            }
        }
    }

    @PluginMethod
    fun dispatch(call: PluginCall) {
        val method = call.getString("method") ?: return call.reject("阅读器缺少命令，请重试。")
        val args = call.getArray("args") ?: return call.reject("阅读器缺少参数，请重试。")
        val longTask = method == "startTask" && args.optJSONObject(0)?.optString("kind") in longTasks
        if (longTask && !visible.value) return call.reject("阅读器已切到后台，请回到视频页面后重新提交任务。")
        val start = if (method == "open" || longTask) CoroutineStart.UNDISPATCHED else CoroutineStart.DEFAULT
        scope.launch(start = start) {
            try {
                val value = if (method == "open") open(args) else withContext(NonCancellable) {
                    JSONTokener(reader.dispatch(method, args)).nextValue()
                }
                ensureActive()
                call.resolve(JSObject().put("value", value))
                if (longTask) main.post { requestNotifications() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: LocalNetworkFailure) {
                call.reject(e.message, "LOCAL_NETWORK")
            } catch (e: IllegalStateException) {
                call.reject(e.message)
            } catch (e: IllegalArgumentException) {
                call.reject(e.message)
            } catch (_: Exception) {
                call.reject("无法执行阅读器命令，请返回首页后重试。")
            }
        }
    }

    @PluginMethod
    fun bind(call: PluginCall) {
        val key = call.getString("clipKey") ?: return call.reject("缺少视频标识，请重新打开视频。")
        main.post {
            clipKey = key
            subscribe()
            call.resolve()
        }
    }

    @PluginMethod
    fun finish(call: PluginCall) {
        main.post {
            call.resolve()
            activity.finish()
        }
    }

    private fun subscribe() {
        subscription?.cancel()
        subscription = null
        frames.clear()
        val key = clipKey.takeIf { visible.value && it.isNotEmpty() }
        application.keepAlive.watch(observer, key)
        if (key == null) return
        subscription = scope.launch {
            fun deliver(data: JSObject) {
                val owner = coroutineContext[Job]
                main.post {
                    if (!visible.value || subscription != owner) return@post
                    if (data.optString("type") == "load-error") application.keepAlive.watch(observer, null)
                    frames.accept(data)
                }
            }
            try {
                // 两个任务共享一个 QuickJS 当前视频，恢复前须等另一任务的打开请求完成。
                application.navigation.withLock {
                    if (reader.state.value?.clipKey != key) {
                        val video = checkNotNull(opened?.takeIf { it.key == key })
                        val restored = withContext(NonCancellable) { reader.open(video.url) }
                        check(restored.clipKey == key)
                    }
                }
                reader.subscribe(key).collect { deliver(JSObject(it.json)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                deliver(JSObject().put("type", "load-error").put("clipKey", key)
                    .put("error", "无法恢复当前视频，请检查网络后重新打开视频。"))
            }
        }
    }

    override fun handleOnResume() {
        visible.value = true
        pendingLaunch?.let { launch ->
            pendingLaunch = null
            reopening.set(launch.getString("clipKey")?.let { OpenedVideo(it, launch.optString("input")) })
            notifyListeners("launch", launch, true)
        }
        subscribe()
    }

    override fun handleOnPause() {
        visible.value = false
        subscribe()
    }

    override fun handleOnDestroy() {
        visible.value = false
        application.keepAlive.watch(observer, null)
        subscription = null
        scope.cancel()
        frames.clear()
    }

    private class OpenedVideo(val key: String, val url: String)

    private companion object {
        const val STATE = "BiliReader"
        val longTasks = setOf("asr", "overview", "chat")
    }
}
