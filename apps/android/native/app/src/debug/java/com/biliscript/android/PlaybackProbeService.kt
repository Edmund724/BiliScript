package com.biliscript.android

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.ResultReceiver
import androidx.core.content.IntentCompat

class PlaybackProbeService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent, flags: Int, startId: Int): Int {
        val channel = NotificationChannel("playback_probe", "播放音频诊断", NotificationManager.IMPORTANCE_LOW)
        requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(channel)
        startForeground(1907, Notification.Builder(this, channel.id)
            .setSmallIcon(R.drawable.ic_reader_task)
            .setContentTitle("正在本机检测播放音频")
            .setContentText("不保存或上传音频。可通过系统共享提示停止检测。")
            .build())
        // Android 14 起，必须先进入 mediaProjection 前台服务，再兑换本次授权。
        IntentCompat.getParcelableExtra(intent, "ready", ResultReceiver::class.java)?.send(Activity.RESULT_OK, null)
        return START_NOT_STICKY
    }
}
