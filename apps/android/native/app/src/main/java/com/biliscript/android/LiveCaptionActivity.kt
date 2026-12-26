package com.biliscript.android

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.service.quicksettings.PendingIntentActivityWrapper
import androidx.core.service.quicksettings.TileServiceCompat
import androidx.lifecycle.lifecycleScope
import com.biliscript.android.model.ProviderFamily
import com.biliscript.android.ui.navigation.mainSettingsIntent
import com.biliscript.android.ui.settings.SettingsSection
import kotlinx.coroutines.launch

internal fun Context.captionSettings() = mainSettingsIntent(this, SettingsSection.SUBTITLE_RECOGNITION.wireKey)

class LiveCaptionActivity : ComponentActivity() {
    companion object {
        fun intent(context: Context) = Intent(context, LiveCaptionActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private var target = ""
    private var provider = ""
    private var providerName = ""
    private var overlayHelp: AlertDialog? = null
    private val projection = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val consent = result.data
        if (result.resultCode != RESULT_OK || consent == null) {
            finish()
            return@registerForActivityResult
        }
        try {
            startForegroundService(Intent(this, LiveCaptionService::class.java)
                .putExtra("target", target).putExtra("provider", provider)
                .putExtra("providerName", providerName).putExtra("consent", consent))
            (application as ReaderApplication).windowCoordinator.closeActiveShareWindow()
            finish()
        } catch (_: RuntimeException) {
            fail("无法启动实时字幕，请解锁屏幕并重新授权。")
        }
    }
    private val recording = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it) requestCapture() else fail("播放音频采集需要录音权限，请在系统设置中允许后重试。")
    }
    private val overlay = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (Settings.canDrawOverlays(this)) requestCapture()
        else showOverlayHelp()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) {
            target = savedInstanceState.getString("target").orEmpty()
            provider = savedInstanceState.getString("provider").orEmpty()
            providerName = savedInstanceState.getString("providerName").orEmpty()
            if (savedInstanceState.getBoolean("overlayHelp")) showOverlayHelp()
            if (target.isNotEmpty()) return
        }
        if (LiveCaptionService.running) {
            AlertDialog.Builder(this).setTitle("实时字幕正在运行")
                .setPositiveButton("停止字幕") { _, _ -> stopService(Intent(this, LiveCaptionService::class.java)) }
                .setNegativeButton("继续识别", null).setOnDismissListener { finish() }.show()
            return
        }
        lifecycleScope.launch {
            val store = (application as ReaderApplication).store
            val settings = store.refreshSettings().getOrElse {
                return@launch fail("无法读取实时字幕设置，请重新打开 BiliScript 后重试。")
            }
            provider = settings.liveCaptionPlatformId
            val selected = store.listProviders(ProviderFamily.ASR).getOrNull()
                ?.firstOrNull { it.enabled && it.id == provider }
            if (selected == null || settings.liveCaptionCloudConfirmedProviderId != provider) {
                startActivity(captionSettings())
                return@launch fail("请在「实时字幕」选择识别平台并确认上传和计费。")
            }
            selected.streamingIssue?.let {
                startActivity(captionSettings())
                return@launch fail(it)
            }
            providerName = selected.name.substringBefore('（')
            selectClient()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("target", target)
        outState.putString("provider", provider)
        outState.putString("providerName", providerName)
        outState.putBoolean("overlayHelp", overlayHelp?.isShowing == true)
        super.onSaveInstanceState(outState)
    }

    private fun selectClient() {
        val clients = biliClientPackages.filter { isTrustedBiliClient(this, it) }
        if (clients.isEmpty()) return fail("未找到可信的哔哩哔哩客户端，请先安装官方客户端。")
        val prefs = getSharedPreferences("live_caption", MODE_PRIVATE)
        fun select(index: Int) {
            target = clients[index]
            prefs.edit().putString("package", target).apply()
            requestCapture()
        }
        if (clients.size == 1) return select(0)
        val labels = clients.map { name ->
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(name, 0))
        }
        var choice = clients.indexOf(prefs.getString("package", null)).coerceAtLeast(0)
        AlertDialog.Builder(this).setTitle("选择要识别的播放音频")
            .setSingleChoiceItems(labels.toTypedArray(), choice) { _, index -> choice = index }
            .setPositiveButton("继续") { _, _ -> select(choice) }
            .setNegativeButton("取消") { _, _ -> finish() }.setOnCancelListener { finish() }.show()
    }

    private fun showOverlayHelp() {
        val access = SpecialAccess.OVERLAY
        overlayHelp = AlertDialog.Builder(this)
            .setTitle("实时字幕需要悬浮窗权限")
            .setMessage(access.guidance)
            .setPositiveButton("重试") { _, _ -> requestCapture() }
            .setNegativeButton("取消") { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .apply {
                if (Build.VERSION.SDK_INT >= 33) {
                    setNeutralButton("应用信息") { _, _ ->
                        if (!access.openAppInfo(this@LiveCaptionActivity, overlay::launch)) showOverlayHelp()
                    }
                }
            }.show()
    }

    private fun requestCapture() {
        if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false) return finish()
        if (!Settings.canDrawOverlays(this)) {
            if (!SpecialAccess.OVERLAY.open(this, overlay::launch)) showOverlayHelp()
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            recording.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        val manager = getSystemService(MediaProjectionManager::class.java)
            ?: return fail("设备不支持播放音频采集，请更换设备。")
        projection.launch(manager.createScreenCaptureIntent())
    }

    private fun fail(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        finish()
    }
}

class LiveCaptionTileService : TileService() {
    companion object {
        @RequiresApi(33)
        fun add(activity: Activity) {
            activity.getSystemService(StatusBarManager::class.java)?.requestAddTileService(
                ComponentName(activity, LiveCaptionTileService::class.java), "实时字幕",
                Icon.createWithResource(activity, R.drawable.ic_live_caption), activity.mainExecutor
            ) { result ->
                if (result != StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED) {
                    Toast.makeText(activity, "请在系统快捷设置中查看「实时字幕」。", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = if (LiveCaptionService.running) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        if (isLocked) unlockAndRun { toggle() } else toggle()
    }

    private fun toggle() {
        if (LiveCaptionService.running) {
            stopService(Intent(this, LiveCaptionService::class.java))
            qsTile?.apply { state = Tile.STATE_INACTIVE; updateTile() }
            return
        }
        TileServiceCompat.startActivityAndCollapse(
            this, PendingIntentActivityWrapper(this, 0, LiveCaptionActivity.intent(this), 0, false)
        )
    }
}
