package com.biliscript.android

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class ReaderTaskService : Service() {
    private val keepAlive get() = (application as ReaderApplication).keepAlive

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        keepAlive.attach(this)
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        keepAlive.interrupt(this, "已达到系统后台运行时限，请返回阅读器重试")
    }

    override fun onDestroy() {
        keepAlive.interrupt(this, "因后台服务中断而停止，请返回阅读器重试")
        super.onDestroy()
    }
}

class CancelReaderTask : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val token = intent.identifier ?: return
        (context.applicationContext as ReaderApplication).keepAlive.cancel(token)
    }
}
