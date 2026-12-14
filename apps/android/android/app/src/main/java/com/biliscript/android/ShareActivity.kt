package com.biliscript.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.biliscript.android.ui.navigation.FeatureSlots
import com.biliscript.android.ui.navigation.LocalRequestNotificationPermission
import com.biliscript.android.ui.navigation.ReaderRoute
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.navigation.mainReaderIntent
import com.biliscript.android.ui.theme.BiliPrimaryButton
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.BiliSurfaceCard
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Transitional standalone Compose host for share/process-text handoff in Stage 235-C.
 * Issue #236 upgrades this Activity into the 70% translucent draggable overlay workspace.
 */
class ShareActivity : ComponentActivity() {
    private val sharedInput = MutableStateFlow<String?>(null)
    private lateinit var notificationPermissionLauncher: ActivityResultLauncher<String>
    private var requestedNotifications = false
    private var visible = false

    override fun onStart() {
        super.onStart()
        visible = true
        (application as ReaderApplication).keepAlive.started()
    }

    override fun onStop() {
        visible = false
        (application as ReaderApplication).keepAlive.stopped()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as ReaderApplication
        app.windowCoordinator.registerShareWindow(this)
        notificationPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) app.keepAlive.refreshNotifications()
        }
        sharedInput.value = sharedVideo(intent)

        setContent {
            val store = remember(app.reader) { app.store }
            val settings by store.settings.collectAsState()
            val input by sharedInput.collectAsState()
            val snapshot by store.snapshot.collectAsState()

            LaunchedEffect(Unit) {
                store.refreshSettings()
            }

            BiliScriptTheme(
                mode = settings.readerTheme,
                palette = settings.readerPalette,
                fontSizeScale = settings.readerFontSizeScale
            ) {
                SyncSystemBars(isDark = BiliScriptTheme.isDark)
                CompositionLocalProvider(
                    LocalRequestNotificationPermission provides ::requestNotificationPermissionIfNeeded
                ) {
                    val activeInput = input
                    if (activeInput.isNullOrBlank()) {
                        ShareInvalidInputView(
                            onClose = { finishAndRemoveTask() }
                        )
                    } else {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .testTag("share_reader_host")
                        ) {
                            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                                FeatureSlots.readerScreen(
                                    ReaderRoute(input = activeInput),
                                    store,
                                    { finishAndRemoveTask() },
                                    { group ->
                                        startActivity(
                                            Intent(this@ShareActivity, MainActivity::class.java)
                                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        )
                                        finishAndRemoveTask()
                                    },
                                    {
                                        startActivity(
                                            Intent(this@ShareActivity, MainActivity::class.java)
                                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        )
                                        finishAndRemoveTask()
                                    }
                                )
                            }
                            HorizontalDivider(color = BiliScriptTheme.colors.border, thickness = 1.dp)
                            Surface(
                                color = BiliScriptTheme.colors.card,
                                tonalElevation = 0.dp,
                                shadowElevation = 0.dp
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .navigationBarsPadding()
                                        .padding(horizontal = BiliScriptSpacing.lg, vertical = BiliScriptSpacing.sm),
                                    horizontalArrangement = Arrangement.spacedBy(BiliScriptSpacing.sm)
                                ) {
                                    BiliSecondaryButton(
                                        text = "关闭",
                                        onClick = { finishAndRemoveTask() },
                                        modifier = Modifier.weight(1f)
                                    )
                                    BiliPrimaryButton(
                                        text = "转入主应用",
                                        onClick = {
                                            startActivity(
                                                mainReaderIntent(
                                                    context = this@ShareActivity,
                                                    input = activeInput,
                                                    clipKey = snapshot?.clipKey.orEmpty()
                                                )
                                            )
                                            finishAndRemoveTask()
                                        },
                                        modifier = Modifier.weight(1f)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        sharedInput.value = sharedVideo(intent)
    }

    override fun onDestroy() {
        (application as ReaderApplication).windowCoordinator.unregisterShareWindow(this)
        super.onDestroy()
    }

    internal fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 33 || !visible || requestedNotifications) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED ||
            shouldShowRequestPermissionRationale(permission)
        ) return
        requestedNotifications = true
        notificationPermissionLauncher.launch(permission)
    }
}

@androidx.compose.runtime.Composable
private fun ShareInvalidInputView(onClose: () -> Unit) {
    val colors = BiliScriptTheme.colors
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = colors.canvas
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(BiliScriptSpacing.lg),
            contentAlignment = Alignment.Center
        ) {
            BiliSurfaceCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "未识别到 B 站视频",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.textPrimary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.sm))
                Text(
                    text = "分享文本中未包含有效的 B 站视频链接或 BV/av 编号，请在 B 站视频页重新分享。",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
                Spacer(modifier = Modifier.height(BiliScriptSpacing.lg))
                BiliPrimaryButton(
                    text = "关闭",
                    onClick = onClose,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
}
