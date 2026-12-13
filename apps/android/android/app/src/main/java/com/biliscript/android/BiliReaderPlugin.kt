package com.biliscript.android

import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import org.json.JSONTokener

@CapacitorPlugin(name = "BiliReader")
class BiliReaderPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var application: ReaderApplication
    private val reader get() = application.reader
    private var openedUrl = ""
    private var clipKey = ""
    private val visible = MutableStateFlow(false)
    private var subscription: Job? = null
    private val frames = ReaderFrames(main) { notifyListeners("readerEvent", it) }

    override fun load() {
        application = activity.application as ReaderApplication
        if (activity !is ShareActivity) notifyListeners("launch", JSObject(), true)
        activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (hasListeners("back")) notifyListeners("back", JSObject()) else activity.finish()
            }
        })
    }

    override fun handleOnNewIntent(intent: Intent) {
        if (activity !is ShareActivity) return
        activity.intent = intent
        clipKey = ""
        subscribe()
        notifyListeners("launch", JSObject().put("input", sharedVideo(intent).orEmpty()), true)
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

    @PluginMethod
    fun dispatch(call: PluginCall) {
        val method = call.getString("method") ?: return call.reject("阅读器缺少命令，请重试。")
        val args = call.getArray("args") ?: return call.reject("阅读器缺少参数，请重试。")
        val start = if (method == "open") CoroutineStart.UNDISPATCHED else CoroutineStart.DEFAULT
        scope.launch(start = start) {
            try {
                val value = if (method == "open") {
                    visible.first { it }
                    application.navigation.withLock {
                        withContext(NonCancellable + Dispatchers.Default) {
                            val event = JSONObject(reader.dispatch(method, args))
                            openedUrl = event.getJSONObject("snapshot").getJSONObject("clip").getString("url")
                            event
                        }
                    }
                } else withContext(NonCancellable) {
                    JSONTokener(reader.dispatch(method, args)).nextValue()
                }
                ensureActive()
                call.resolve(JSObject().put("value", value))
            } catch (e: CancellationException) {
                throw e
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
        if (!visible.value || clipKey.isEmpty()) return
        val key = clipKey
        subscription = scope.launch {
            fun deliver(data: JSObject) {
                val owner = coroutineContext[Job]
                main.post {
                    if (visible.value && subscription == owner) frames.accept(data)
                }
            }
            try {
                // 两个任务共享一个 QuickJS 当前视频，恢复前须等另一任务的打开请求完成。
                application.navigation.withLock {
                    if (reader.state.value?.clipKey != key) {
                        val restored = withContext(NonCancellable) { reader.open(openedUrl) }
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
        subscribe()
    }

    override fun handleOnPause() {
        visible.value = false
        subscribe()
    }

    override fun handleOnDestroy() {
        visible.value = false
        subscription = null
        scope.cancel()
        frames.clear()
    }
}
