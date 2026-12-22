package com.biliscript.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import java.util.UUID
import org.json.JSONObject

internal const val OPEN_READER_TASK = "com.biliscript.android.OPEN_READER_TASK"
internal const val READER_TASK_ACTIVITY = "com.biliscript.android.ReaderTaskActivity"
private const val CHANNEL = "reader_tasks"
internal const val PROGRESS_ID = 1
private const val RESULT_ID = 2

internal class TaskNotice(task: JSONObject, clip: JSONObject) {
    val token = UUID.randomUUID().toString()
    val clipKey = task.getString("clipKey")
    val input = clip.getString("url")
    val kind = task.getString("kind")
    val conversationId = if (kind == "chat") task.getString("conversationId") else null
    val title = clip.optString("title").lineSequence().first()
    val label = when (kind) {
        "asr" -> "语音转写"
        "ocr" -> "画面字幕识别"
        "overview" -> "章节概览"
        "chat" -> "视频对话"
        else -> error("此任务不支持后台运行，请在阅读器中操作。")
    }
    var progress = "正在处理"
}

internal class ReaderTaskNotifications(private val app: Context) {
    private val manager = app.getSystemService(NotificationManager::class.java)!!

    fun createChannel() {
        manager.createNotificationChannel(NotificationChannel(
            CHANNEL, "阅读器任务", NotificationManager.IMPORTANCE_LOW
        ).apply {
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        })
    }

    private fun builder(notice: TaskNotice): Notification.Builder {
        val open = Intent(OPEN_READER_TASK)
            .setClassName(app, READER_TASK_ACTIVITY)
            .setIdentifier(notice.token)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("input", notice.input)
            .putExtra("clipKey", notice.clipKey)
            .putExtra("kind", notice.kind)
        notice.conversationId?.let { open.putExtra("conversationId", it) }
        return Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_reader_task)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setContentIntent(PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE))
    }

    fun progress(notice: TaskNotice): Notification {
        val cancel = Intent(app, CancelReaderTask::class.java).setIdentifier(notice.token)
        val action = PendingIntent.getBroadcast(app, 0, cancel, PendingIntent.FLAG_IMMUTABLE)
        val builder = builder(notice)
            .setContentTitle("${notice.label} · ${notice.title}")
            .setContentText(notice.progress)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "取消", action).build())
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.build()
    }

    fun idle(): Notification = Notification.Builder(app, CHANNEL)
        .setSmallIcon(R.drawable.ic_reader_task)
        .setContentTitle("阅读器任务已结束")
        .build()

    fun update(notice: TaskNotice, primary: Boolean) {
        post(if (primary) null else notice.token, PROGRESS_ID) { progress(notice) }
    }

    fun finish(notice: TaskNotice, result: String) {
        post(notice.token, RESULT_ID) {
            builder(notice).setContentTitle("${notice.label}$result")
                .setContentText(notice.title)
                .setAutoCancel(true)
                .build()
        }
    }

    private fun post(tag: String?, id: Int, build: () -> Notification) {
        if (Build.VERSION.SDK_INT >= 33 &&
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        try {
            manager.notify(tag, id, build())
        } catch (_: RuntimeException) {
            Log.w("BiliScript", "阅读器任务通知发送失败，请检查系统通知设置。")
        }
    }

    fun remove(notice: TaskNotice) {
        try {
            manager.cancel(notice.token, PROGRESS_ID)
        } catch (_: RuntimeException) {
            Log.w("BiliScript", "无法移除阅读器任务通知，请在通知栏中清除。")
        }
    }
}
