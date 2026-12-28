package com.biliscript.android

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch

class LiveCaptionService : Service() {
    companion object {
        internal var running = false
            private set
        private const val STOP = "com.biliscript.android.STOP_CAPTIONS"
    }

    private val scope = MainScope()
    private val paused = MutableStateFlow(false)
    private var session: Job? = null
    private var projection: MediaProjection? = null
    private var overlay: LiveCaptionOverlay? = null
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = finishSession()
    }

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        ContextCompat.registerReceiver(this, screen, IntentFilter(Intent.ACTION_SCREEN_OFF),
            ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
        if (intent.action == STOP) {
            finishSession()
            return START_NOT_STICKY
        }
        if (running) return START_NOT_STICKY
        try {
            val client = requireNotNull(intent.getStringExtra("target"))
            val provider = requireNotNull(intent.getStringExtra("provider"))
            val name = requireNotNull(intent.getStringExtra("providerName"))
            val consent = requireNotNull(IntentCompat.getParcelableExtra(intent, "consent", Intent::class.java))
            check(isTrustedBiliClient(this, client))
            val uid = packageManager.getPackageUid(client, 0)
            check(canDisplay())
            startForeground(1906, notification(name))
            val manager = requireNotNull(getSystemService(MediaProjectionManager::class.java))
            val capture = requireNotNull(manager.getMediaProjection(Activity.RESULT_OK, consent))
            projection = capture
            capture.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() = finishSession()
            }, Handler(Looper.getMainLooper()))
            val view = LiveCaptionOverlay(this, name,
                onPause = { paused.value = it },
                onStop = ::finishSession,
                onRetry = { listen(capture, uid, provider) },
                onSettings = {
                    startActivity(captionSettings())
                    finishSession()
                }
            )
            overlay = view
            view.show()
            running = true
            listen(capture, uid, provider)
        } catch (_: Exception) {
            Toast.makeText(this, "启动实时字幕失败，请检查 B 站客户端及采集和悬浮窗权限。", Toast.LENGTH_LONG).show()
            finishSession()
        }
        return START_NOT_STICKY
    }

    private fun canDisplay() = Settings.canDrawOverlays(this) &&
        getSystemService(PowerManager::class.java)?.isInteractive == true &&
        getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == false

    private fun listen(capture: MediaProjection, uid: Int, provider: String) {
        val view = overlay ?: return
        val feedback = (application as ReaderApplication).storage.feedback
        session?.cancel()
        session = scope.launch(Dispatchers.Main.immediate) {
            try {
                paused.collectLatest { suspended ->
                    if (suspended) return@collectLatest
                    runCaptionPlayback(
                        playbackFrames(capture, uid).onEach {
                            if (!canDisplay()) finishSession()
                        },
                        view::status, view::clearDraft, view::caption, feedback
                    ) { diagnostic, audio, ready, caption ->
                        streamLiveCaptions(this@LiveCaptionService, provider, diagnostic, audio, ready, caption)
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: CaptionStreamException) {
                view.error(error.message.orEmpty())
            } catch (_: Exception) {
                feedback.task("live").apply { reason("media") }.finish(failed = true)
                view.error("无法读取播放音频，请检查 B 站播放状态和录音权限后重试。")
            }
        }
    }

    private fun notification(provider: String): Notification {
        val channel = NotificationChannel("live_captions", "实时字幕", NotificationManager.IMPORTANCE_LOW)
        requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(channel)
        val action = PendingIntent.getService(this, 0, Intent(this, LiveCaptionService::class.java).setAction(STOP),
            PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, channel.id)
            .setSmallIcon(R.drawable.ic_live_caption)
            .setContentTitle("B 站实时字幕")
            .setContentText("识别平台 · $provider")
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "停止字幕", action).build())
            .build()
    }

    private fun finishSession() {
        session?.cancel()
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        unregisterReceiver(screen)
        scope.cancel()
        projection?.stop()
        projection = null
        overlay?.close()
        overlay = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
