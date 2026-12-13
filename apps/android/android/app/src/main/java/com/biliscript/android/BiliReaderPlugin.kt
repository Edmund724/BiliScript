package com.biliscript.android

import android.os.Handler
import android.os.Looper
import androidx.activity.OnBackPressedCallback
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONTokener

@CapacitorPlugin(name = "BiliReader")
class BiliReaderPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var reader: ReaderHost
    private var clipKey = ""
    private var visible = false
    private var subscription: Job? = null
    private val frames = ReaderFrames(main) { notifyListeners("readerEvent", it) }

    override fun load() {
        reader = (activity.application as ReaderApplication).reader
        activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (hasListeners("back")) notifyListeners("back", JSObject()) else activity.finish()
            }
        })
    }

    @PluginMethod
    fun dispatch(call: PluginCall) {
        val method = call.getString("method") ?: return call.reject("阅读器缺少命令，请重试。")
        val args = call.getArray("args") ?: return call.reject("阅读器缺少参数，请重试。")
        scope.launch {
            try {
                val value = withContext(NonCancellable) { reader.dispatch(method, args) }
                ensureActive()
                call.resolve(JSObject().put("value", JSONTokener(value).nextValue()))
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
        frames.clear()
        if (!visible || clipKey.isEmpty()) return
        val key = clipKey
        subscription = scope.launch {
            reader.subscribe(key).collect { event ->
                val data = JSObject(event.json)
                main.post {
                    if (visible && subscription == coroutineContext[Job]) frames.accept(data)
                }
            }
        }
    }

    override fun handleOnResume() {
        visible = true
        subscribe()
    }

    override fun handleOnPause() {
        visible = false
        subscribe()
    }

    override fun handleOnDestroy() {
        visible = false
        subscription = null
        scope.cancel()
        frames.clear()
    }
}
