package com.biliscript.android

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast

internal object QuickCompanion {
    private const val ENTRY = "com.biliscript.android.QuickCompanionActivity"
    private const val BALL = "showBall"
    private var visibleReaders = 0
    internal var listener: CompanionMediaService? = null

    fun readerVisible(visible: Boolean) {
        visibleReaders += if (visible) 1 else -1
        listener?.refresh()
    }

    fun canShowBall(context: Context) = visibleReaders == 0 && isBallEnabled(context) &&
        Settings.canDrawOverlays(context) && !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked

    private fun prefs(context: Context) = context.getSharedPreferences("quick_companion", Context.MODE_PRIVATE)

    fun isBallEnabled(context: Context): Boolean = prefs(context).getBoolean(BALL, false)

    fun setBallEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(BALL, enabled).apply()
        listener?.refresh()
    }

    fun hasMediaAccess(context: Context): Boolean =
        context.getSystemService(NotificationManager::class.java)
            .isNotificationListenerAccessGranted(ComponentName(context, CompanionMediaService::class.java))

    fun openMediaSettings(context: Context): Boolean {
        val detail = if (Build.VERSION.SDK_INT >= 30) {
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                ComponentName(context, CompanionMediaService::class.java).flattenToString()
            )
        } else null
        return launchSettings(context, detail, Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
    }

    fun openOverlaySettings(context: Context): Boolean {
        val detail = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + context.packageName))
        if (Build.VERSION.SDK_INT >= 30) {
            Toast.makeText(context, "请在应用列表中选择 BiliScript 并允许显示悬浮窗", Toast.LENGTH_LONG).show()
        }
        return launchSettings(context, detail, Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
    }

    private fun launchSettings(context: Context, detail: Intent?, fallback: String): Boolean {
        for (intent in listOfNotNull(detail, Intent(fallback))) {
            try {
                context.startActivity(intent)
                return true
            } catch (_: android.content.ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                break
            }
        }
        Toast.makeText(context, "无法打开授权页，请在系统设置中查找 BiliScript 的特殊应用权限。", Toast.LENGTH_LONG).show()
        return false
    }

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

    fun isInternalLaunch(intent: Intent): Boolean =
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

    @Suppress("DEPRECATION")
    private fun openCompanion() {
        val intent = QuickCompanion.intent(this)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE))
        } else {
            startActivityAndCollapse(intent)
        }
    }
}
