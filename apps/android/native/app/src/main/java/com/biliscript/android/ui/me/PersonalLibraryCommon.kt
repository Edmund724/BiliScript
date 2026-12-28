package com.biliscript.android.ui.me

import android.app.Activity
import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.biliscript.android.RESULT_BILI_RISK
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.libraryEntry
import com.biliscript.android.libraryIntent
import com.biliscript.mobile.me.AuthAccountState
import com.biliscript.android.store.ReaderStore
import com.biliscript.android.ui.home.rememberBiliCoverBitmap
import com.biliscript.android.ui.navigation.CtrlShortcut
import com.biliscript.android.ui.navigation.LocalOpenInReader
import com.biliscript.mobile.me.LibraryHost
import com.biliscript.mobile.me.LocalLibraryHost
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch

private fun formatViewedAt(viewAtSec: Long): String {
    if (viewAtSec <= 0L) return ""
    return runCatching {
        val target = Date(viewAtSec * 1000L)
        val nowCal = Calendar.getInstance()
        val targetCal = Calendar.getInstance().apply { time = target }
        val pattern = if (nowCal.get(Calendar.YEAR) == targetCal.get(Calendar.YEAR)) {
            "MM-dd HH:mm"
        } else {
            "yyyy-MM-dd HH:mm"
        }
        SimpleDateFormat(pattern, Locale.getDefault()).format(target)
    }.getOrDefault("")
}

@Composable
private fun rememberOfficialLibraryLauncher(
    store: ReaderStore,
    onOpenVideo: (input: String) -> Unit,
    onError: (String) -> Unit
): (page: String) -> Unit {
    val context = LocalContext.current
    val settings by store.settings.collectAsState()
    val latestSettings by rememberUpdatedState(settings)
    val latestOnOpenVideo by rememberUpdatedState(onOpenVideo)
    val latestOnError by rememberUpdatedState(onError)

    val launcher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_BILI_RISK) store.authManager.requests.pause()
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val selectedVideo = result.data?.getStringExtra("video")?.takeIf { it.isNotBlank() }
            ?: return@rememberLauncherForActivityResult
        latestOnOpenVideo(selectedVideo)
    }

    return remember(context, launcher) {
        { page: String ->
            if (libraryEntry(page) == null) {
                latestOnError("暂不支持该官方片单入口，请从页面按钮重新打开。")
            } else {
                runCatching {
                    launcher.launch(
                        libraryIntent(
                            context = context,
                            page = page,
                            settings = latestSettings
                        )
                    )
                }.onFailure {
                    latestOnError("无法打开官方片单页面，请稍后重试。")
                }
            }
        }
    }
}

@Composable
internal fun AndroidLibrary(
    store: ReaderStore,
    authManager: BiliAuthManager,
    page: String,
    onOpenVideo: (String) -> Unit,
    content: @Composable (AuthAccountState, String?, () -> Unit) -> Unit
) {
    val account by store.accountState.collectAsState()
    val mid = (account as? AuthAccountState.Authenticated)?.mid
    var officialError by remember(mid) { mutableStateOf<String?>(null) }
    val launch = rememberOfficialLibraryLauncher(store, onOpenVideo) { officialError = it }
    LaunchedEffect(authManager) { authManager.initialize() }
    val openInReader = LocalOpenInReader.current
    val host = remember(openInReader) {
        LibraryHost(
            coverBitmap = { rememberBiliCoverBitmap(it) },
            formatViewedAt = ::formatViewedAt,
            openInReader = openInReader,
            searchShortcut = { find -> CtrlShortcut(KeyEvent.KEYCODE_F, "搜索片单", find) },
            refreshShortcut = { label, refresh -> CtrlShortcut(KeyEvent.KEYCODE_R, label, refresh) },
            backHandler = { enabled, back -> BackHandler(enabled, onBack = back) }
        )
    }
    CompositionLocalProvider(LocalLibraryHost provides host) {
        key(mid) {
            content(account, officialError) {
                officialError = null
                launch(page)
            }
        }
    }
}
