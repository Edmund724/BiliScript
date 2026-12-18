package com.biliscript.android.store

import android.app.Activity
import android.os.Looper
import java.lang.ref.WeakReference

/**
 * Coordinates single-window deduplication between [com.biliscript.android.MainActivity]
 * and an auxiliary [com.biliscript.android.ShareActivity] without holding strong Activity references.
 */
internal class WindowCoordinator {
    private val lock = Any()
    private var shareWindow: WeakReference<Activity>? = null

    fun registerShareWindow(activity: Activity) {
        synchronized(lock) {
            shareWindow = WeakReference(activity)
        }
    }

    fun unregisterShareWindow(activity: Activity) {
        synchronized(lock) {
            if (shareWindow?.get() === activity) {
                shareWindow = null
            }
        }
    }

    fun hasActiveShareWindow(): Boolean = synchronized(lock) {
        val current = shareWindow?.get()
        current != null && !current.isFinishing && !current.isDestroyed
    }

    fun closeActiveShareWindow(): Boolean {
        val target = synchronized(lock) {
            val current = shareWindow?.get()
            shareWindow = null
            current
        } ?: return false
        if (target.isFinishing || target.isDestroyed) return false
        val closeAction = {
            if (!target.isFinishing && !target.isDestroyed) {
                target.finishAndRemoveTask()
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            closeAction()
        } else {
            target.runOnUiThread(closeAction)
        }
        return true
    }
}
