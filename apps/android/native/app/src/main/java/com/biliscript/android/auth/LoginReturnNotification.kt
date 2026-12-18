package com.biliscript.android.auth

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.biliscript.android.MainActivity
import com.biliscript.android.R

private const val LOGIN_CHANNEL = "login_return"
private const val LOGIN_NOTICE = 1

internal fun clearLoginReturnNotification(context: Context) {
    context.getSystemService(NotificationManager::class.java)?.cancel(LOGIN_CHANNEL, LOGIN_NOTICE)
}

internal fun showLoginReturnNotification(context: Context) {
    if (Build.VERSION.SDK_INT >= 33 &&
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    if (!manager.areNotificationsEnabled()) return
    try {
        manager.createNotificationChannel(
            NotificationChannel(LOGIN_CHANNEL, "登录确认", NotificationManager.IMPORTANCE_LOW)
        )
        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val notice = Notification.Builder(context, LOGIN_CHANNEL)
            .setSmallIcon(R.drawable.ic_reader_task)
            .setContentTitle("B 站登录成功")
            .setContentText("点按返回 BiliScript")
            .setContentIntent(PendingIntent.getActivity(context, LOGIN_NOTICE, open, PendingIntent.FLAG_IMMUTABLE))
            .setVisibility(Notification.VISIBILITY_SECRET)
            .setAutoCancel(true)
            .setTimeoutAfter(120_000L)
            .build()
        manager.notify(LOGIN_CHANNEL, LOGIN_NOTICE, notice)
    } catch (_: SecurityException) {
        // 系统允许在授权检查与发送之间撤回通知权限。
    }
}
