package com.biliscript.android

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.StatusBarManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.service.quicksettings.PendingIntentActivityWrapper
import androidx.core.service.quicksettings.TileServiceCompat
import com.biliscript.android.ui.reader.ReaderSessionState

internal enum class BallMode { OFF, SHARE, AUTO }

internal enum class SpecialAccess(val label: String, private val instruction: String) {
    OVERLAY("悬浮窗权限", "在「显示在其他应用上层」中选择 BiliScript 并允许显示。"),
    NOTIFICATIONS("通知使用权", "在「通知使用权」中允许「BiliScript 播放识别」。");

    val guidance: String
        get() = if (Build.VERSION.SDK_INT < 33) instruction else
            "$instruction\n\n若系统提示「受限设置」，请先确认 APK 来源可信，再到 BiliScript 的「应用信息」→「更多」→「允许受限制的设置」，返回后重试。"

    fun open(context: Context, launch: (Intent) -> Unit = context::startActivity): Boolean {
        val action = when (this) {
            OVERLAY -> Settings.ACTION_MANAGE_OVERLAY_PERMISSION
            NOTIFICATIONS -> Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS
        }
        val detail = when {
            this == OVERLAY && Build.VERSION.SDK_INT < 30 -> Intent(action, Uri.parse("package:${context.packageName}"))
            this == NOTIFICATIONS && Build.VERSION.SDK_INT >= 30 ->
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                    Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    ComponentName(context, CompanionMediaService::class.java).flattenToString()
                )
            else -> null
        }
        if (detail != null && tryLaunch(detail, launch)) return true
        if (!tryLaunch(Intent(action), launch)) return false
        Toast.makeText(context, instruction, Toast.LENGTH_LONG).show()
        return true
    }

    fun openAppInfo(context: Context, launch: (Intent) -> Unit = context::startActivity): Boolean {
        val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
        if (tryLaunch(details, launch)) return true
        Toast.makeText(context, "无法打开应用信息，请在系统「设置 → 应用」中选择 BiliScript。", Toast.LENGTH_LONG).show()
        return false
    }

    private fun tryLaunch(intent: Intent, launch: (Intent) -> Unit): Boolean = try {
        launch(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }
}

internal object QuickCompanion {
    private const val ENTRY = "com.biliscript.android.QuickCompanionActivity"
    private const val RESUME = "com.biliscript.android.RESUME_COMPANION"
    private const val BALL = "showBall"
    private const val AUTO = "autoPlayback"
    private var visibleReaders = 0
    private var sharedSession: ReaderSessionState? = null
    private var playbackActive = false
    private var playbackDismissed = false
    private var ball: CompanionBall? = null
    internal var listener: CompanionMediaService? = null

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = render(context.applicationContext)
    }

    private fun prefs(context: Context) = context.getSharedPreferences("quick_companion", Context.MODE_PRIVATE)

    fun mode(context: Context): BallMode {
        val prefs = prefs(context)
        if (!prefs.getBoolean(BALL, false) || !Settings.canDrawOverlays(context)) return BallMode.OFF
        return if (prefs.getBoolean(AUTO, false) && hasMediaAccess(context)) BallMode.AUTO else BallMode.SHARE
    }

    fun setMode(context: Context, mode: BallMode) {
        prefs(context).edit()
            .putBoolean(BALL, mode != BallMode.OFF)
            .putBoolean(AUTO, mode == BallMode.AUTO)
            .apply()
        playbackDismissed = false
        listener?.refresh()
        render(context.applicationContext)
    }

    fun readerStarted() {
        visibleReaders++
        ball?.hide()
    }

    fun readerStopped(context: Context, shared: ReaderSessionState? = null) {
        visibleReaders--
        if (shared != null) sharedSession = shared
        render(context.applicationContext)
    }

    fun playbackChanged(source: CompanionMediaService, active: Boolean) {
        if (listener !== source) return
        playbackActive = active
        if (!active) playbackDismissed = false
        render(source.applicationContext)
    }

    fun resumeSession(intent: Intent): ReaderSessionState? =
        if (isInternalLaunch(intent) && intent.action == RESUME) sharedSession else null

    private fun usePlayback(mode: BallMode) = mode == BallMode.AUTO && playbackActive && !playbackDismissed

    private fun openBall(app: Context) {
        val launch = intent(app)
        if (!usePlayback(mode(app))) {
            if (sharedSession == null) return
            launch.action = RESUME
        }
        app.startActivity(launch)
    }

    private fun createBall(app: Context): CompanionBall {
        ContextCompat.registerReceiver(app, screenReceiver, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
        return CompanionBall(
            app,
            onOpen = { openBall(app) },
            onClose = {
                sharedSession = null
                playbackDismissed = playbackActive
                render(app)
            }
        )
    }

    private fun render(app: Context) {
        val currentMode = mode(app)
        if (currentMode == BallMode.OFF) sharedSession = null
        if (!usePlayback(currentMode) && sharedSession == null) {
            val previous = ball ?: return
            previous.hide()
            app.unregisterReceiver(screenReceiver)
            ball = null
            return
        }
        val button = ball ?: createBall(app).also { ball = it }
        if (visibleReaders == 0 && app.getSystemService(PowerManager::class.java).isInteractive &&
            !app.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            button.show()
        } else {
            button.hide()
        }
    }

    fun hasMediaAccess(context: Context): Boolean =
        context.getSystemService(NotificationManager::class.java)
            .isNotificationListenerAccessGranted(ComponentName(context, CompanionMediaService::class.java))

    fun addTile(activity: Activity) {
        if (Build.VERSION.SDK_INT < 33) return
        val label = "BiliScript 伴读"
        activity.getSystemService(StatusBarManager::class.java).requestAddTileService(
            ComponentName(activity, CompanionTileService::class.java),
            label, Icon.createWithResource(activity, R.drawable.ic_reader_task), activity.mainExecutor
        ) { result ->
            val message = when (result) {
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED -> "已添加伴读按钮"
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> "伴读按钮已在快捷设置中"
                StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> return@requestAddTileService
                else -> "请下拉快捷设置，点击编辑并添加「$label」。"
            }
            Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
        }
    }

    // 外部分享入口只处理显式分享的文本，不接受触发本机播放识别的 action 或 extras。
    fun intent(context: Context) = Intent().setClassName(context, ENTRY).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun isLookup(intent: Intent): Boolean = isInternalLaunch(intent) && intent.action != RESUME

    private fun isInternalLaunch(intent: Intent): Boolean =
        intent.component?.className == ENTRY && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
}

class CompanionTileService : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        if (isLocked) unlockAndRun { openCompanion() } else openCompanion()
    }

    private fun openCompanion() {
        val intent = QuickCompanion.intent(this)
        TileServiceCompat.startActivityAndCollapse(
            this,
            PendingIntentActivityWrapper(this, 0, intent, 0, false)
        )
    }
}
