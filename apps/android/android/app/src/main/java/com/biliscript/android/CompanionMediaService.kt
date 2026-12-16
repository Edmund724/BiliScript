package com.biliscript.android

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.service.notification.NotificationListenerService
import androidx.core.content.ContextCompat

internal data class BiliPlayback(
    val mediaId: String,
    val title: String,
    val durationMs: Long,
    val coverPath: String
)

private const val PAUSE_WINDOW_MS = 30_000L

private fun Context.trustedSessions(): List<MediaController> {
    val sessions = getSystemService(MediaSessionManager::class.java) ?: return emptyList()
    return try {
        sessions.getActiveSessions(ComponentName(this, CompanionMediaService::class.java))
            .filter { isTrustedBiliClient(this, it.packageName) }
    } catch (_: SecurityException) {
        emptyList()
    }
}

private fun PlaybackState?.remainingMs(): Long = when (this?.state) {
    PlaybackState.STATE_PLAYING -> Long.MAX_VALUE
    PlaybackState.STATE_PAUSED -> {
        val elapsed = SystemClock.elapsedRealtime() - lastPositionUpdateTime
        if (elapsed in 0 until PAUSE_WINDOW_MS && lastPositionUpdateTime > 0) PAUSE_WINDOW_MS - elapsed else 0
    }
    else -> 0
}

internal fun Context.readBiliPlayback(): BiliPlayback? {
    if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false ||
        !QuickCompanion.hasMediaAccess(this)) return null
    val controller = trustedSessions().singleOrNull { it.playbackState.remainingMs() > 0 } ?: return null
    val metadata = controller.metadata ?: return null
    return BiliPlayback(
        metadata.getString(MediaMetadata.METADATA_KEY_MEDIA_ID) ?: return null,
        metadata.getString(MediaMetadata.METADATA_KEY_TITLE)
            ?: metadata.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE) ?: return null,
        metadata.getLong(MediaMetadata.METADATA_KEY_DURATION),
        metadata.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI)?.let { Uri.parse(it).path }.orEmpty()
    )
}

class CompanionMediaService : NotificationListenerService() {
    private val handler = Handler(Looper.getMainLooper())
    private val sessionManager by lazy { requireNotNull(getSystemService(MediaSessionManager::class.java)) }
    private var observing = false
    private var sessions = emptyList<MediaController>()
    private var ball: CompanionBall? = null
    private val timeout = Runnable { render() }

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = render()
    }
    private val events = object : MediaController.Callback() {
        override fun onPlaybackStateChanged(state: PlaybackState?) = render()
        override fun onSessionDestroyed() = updateSessions()
    }
    private val sessionListener = MediaSessionManager.OnActiveSessionsChangedListener { updateSessions() }

    override fun onListenerConnected() {
        super.onListenerConnected()
        QuickCompanion.listener = this
        refresh()
    }

    override fun onListenerDisconnected() {
        disconnect()
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        disconnect()
        super.onDestroy()
    }

    private fun disconnect() {
        if (QuickCompanion.listener === this) QuickCompanion.listener = null
        stopObserving()
    }

    internal fun refresh() {
        if (!QuickCompanion.isBallEnabled(this) || !QuickCompanion.hasMediaAccess(this) ||
            !android.provider.Settings.canDrawOverlays(this)) {
            stopObserving()
            return
        }
        if (observing) return render()
        try {
            sessionManager.addOnActiveSessionsChangedListener(
                sessionListener, ComponentName(this, CompanionMediaService::class.java), handler
            )
        } catch (_: SecurityException) {
            return
        }
        ContextCompat.registerReceiver(this, screenReceiver, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
        observing = true
        updateSessions()
    }

    private fun stopObserving() {
        if (!observing) return
        observing = false
        sessionManager.removeOnActiveSessionsChangedListener(sessionListener)
        unregisterReceiver(screenReceiver)
        updateSessions()
        ball = null
    }

    private fun updateSessions() {
        sessions.forEach { it.unregisterCallback(events) }
        sessions = if (observing) trustedSessions() else emptyList()
        sessions.forEach { it.registerCallback(events, handler) }
        render()
    }

    private fun render() {
        handler.removeCallbacks(timeout)
        val remaining = sessions.maxOfOrNull { it.playbackState.remainingMs() } ?: 0L
        if (remaining == 0L || !QuickCompanion.canShowBall(this) ||
            getSystemService(PowerManager::class.java)?.isInteractive != true) {
            ball?.hide()
            return
        }
        if (remaining < Long.MAX_VALUE) handler.postDelayed(timeout, remaining)
        val button = ball ?: CompanionBall(
            this,
            onOpen = { startActivity(QuickCompanion.intent(this)) },
            onClose = { QuickCompanion.setBallEnabled(this, false) }
        ).also { ball = it }
        button.show()
    }
}
