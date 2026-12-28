@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import com.biliscript.mobile.me.*
import com.biliscript.mobile.theme.BiliConfirmDialog
import platform.Foundation.*

private enum class LibraryPage(val official: String) {
    HISTORY("https://www.bilibili.com/account/history"),
    FAVORITES("https://space.bilibili.com/"),
    LATER("https://www.bilibili.com/watchlater/")
}

private fun appleLibraryHost(): LibraryHost {
    val year = NSDateFormatter().apply { dateFormat = "yyyy" }
    val recent = NSDateFormatter().apply { dateFormat = "MM-dd HH:mm" }
    val earlier = NSDateFormatter().apply { dateFormat = "yyyy-MM-dd HH:mm" }
    return LibraryHost(
        coverBitmap = { rememberAppleCoverBitmap(it) },
        formatViewedAt = { seconds ->
            if (seconds <= 0) "" else {
                val date = NSDate.dateWithTimeIntervalSince1970(seconds.toDouble())
                val formatter = if (year.stringFromDate(date) == year.stringFromDate(NSDate())) recent else earlier
                formatter.stringFromDate(date)
            }
        }
    )
}

private val facePath = Regex("""(?:https?:)?//i([012])\.hdslb\.com/bfs/face/([a-zA-Z0-9_-]{1,128})\.(?:jpe?g|png|webp)""")

@Composable
private fun avatar(profile: AuthAccountState.Authenticated): ImageBitmap? {
    val match = facePath.matchEntire(profile.faceUrl.orEmpty()) ?: return null
    val (index, file) = match.destructured
    var bitmap by remember(profile) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(profile) {
        val suffix = profile.faceUrl.orEmpty().substringAfterLast('.')
        val address = checkNotNull(NSURL.URLWithString("https://i$index.hdslb.com/bfs/face/$file.$suffix@128w_128h_1c.webp"))
        val request = NSMutableURLRequest.requestWithURL(address).apply {
            setValue("https://www.bilibili.com/", forHTTPHeaderField = "Referer")
            setValue("image/webp", forHTTPHeaderField = "Accept")
            setValue("identity", forHTTPHeaderField = "Accept-Encoding")
        }
        val config = NSURLSessionConfiguration.ephemeralSessionConfiguration().apply {
            HTTPShouldSetCookies = false
            HTTPCookieStorage = null
            URLCredentialStorage = null
            URLCache = null
            timeoutIntervalForResource = 15.0
        }
        val response = AppleCoverResponse()
        val session = NSURLSession.sessionWithConfiguration(config, delegate = response, delegateQueue = null)
        try {
            session.dataTaskWithRequest(request).resume()
            bitmap = response.image()
        } finally {
            session.invalidateAndCancel()
        }
    }
    return bitmap
}

@Composable
internal fun AppleBiliProfile(
    account: AppleBiliAccount,
    navigation: AppleHomeNavigation,
    onOpenVideo: (String) -> Unit,
    onSettings: () -> Unit,
    onModels: () -> Unit
) {
    val state = account.state
    var page by rememberSaveable { mutableStateOf<LibraryPage?>(null) }
    var login by remember { mutableStateOf(false) }
    var confirmLogout by remember((state as? AuthAccountState.Authenticated)?.mid) { mutableStateOf(false) }
    LaunchedEffect(navigation.showHistory) {
        if (navigation.showHistory) {
            navigation.showHistory = false
            login = false
            page = LibraryPage.HISTORY
        }
    }
    val openLogin = { if (account.paused) account.restore() else login = true }
    if (login) {
        AppleBiliLogin(account, onBack = { login = false })
        return
    }

    val selected = page
    if (selected == null) {
        MeTabContent(
            accountState = state,
            avatar = (state as? AuthAccountState.Authenticated)?.let { avatar(it) },
            onRefreshAccount = account::refresh,
            onOpenAuthLogin = openLogin,
            onOpenWatchHistory = { page = LibraryPage.HISTORY },
            onOpenFavorites = { page = LibraryPage.FAVORITES },
            onOpenWatchLater = { page = LibraryPage.LATER },
            onOpenSettings = onSettings,
            onOpenModels = onModels,
            onRequestLogout = { confirmLogout = true }
        )
    } else {
        val host = remember { appleLibraryHost() }
        val uri = LocalUriHandler.current
        val current = account.library
        val back = { page = null }
        AppleBack(!confirmLogout && account.notice == null, back)
        var officialError by remember(selected) { mutableStateOf<String?>(null) }
        val openWeb = {
            officialError = runCatching { uri.openUri(selected.official) }.exceptionOrNull()?.let {
                "无法打开官方片单页面，请稍后重试。"
            }
        }
        CompositionLocalProvider(LocalLibraryHost provides host) {
            key((state as? AuthAccountState.Authenticated)?.mid) {
                when (selected) {
                    LibraryPage.FAVORITES -> FavoritesContent(
                        accountState = state,
                        loadFolders = { checkNotNull(current).folders() },
                        loadPreview = { checkNotNull(current).preview(it) },
                        loadVideos = { folder, number, query -> checkNotNull(current).videos(folder, number, query) },
                        officialError = officialError,
                        onBack = back, onOpenVideo = onOpenVideo, onOpenAuthLogin = openLogin, onOpenOfficialWeb = openWeb
                    )
                    LibraryPage.HISTORY -> WatchHistoryList(
                        accountState = state,
                        loadPage = { cursor, size -> checkNotNull(current).history(cursor, size) },
                        officialError = officialError,
                        onBack = back, onOpenVideo = onOpenVideo, onOpenAuthLogin = openLogin, onOpenOfficialWeb = openWeb
                    )
                    LibraryPage.LATER -> WatchLaterList(
                        accountState = state,
                        loadPage = { number, size, query -> checkNotNull(current).watchLater(number, size, query) },
                        officialError = officialError,
                        onBack = back, onOpenVideo = onOpenVideo, onOpenAuthLogin = openLogin, onOpenOfficialWeb = openWeb
                    )
                }
            }
        }
    }
    if (confirmLogout && state is AuthAccountState.Authenticated) {
        AccountLogoutDialog(
            onConfirm = { confirmLogout = false; account.logout() },
            onDismiss = { confirmLogout = false }
        )
    }
    account.notice?.let { message ->
        val loggedIn = state is AuthAccountState.Authenticated
        BiliConfirmDialog(
            title = "B 站账号",
            message = message,
            confirmLabel = if (account.paused || loggedIn) "重试" else "重新登录",
            onConfirm = {
                account.dismissNotice()
                if (loggedIn) account.refresh() else openLogin()
            },
            onDismiss = account::dismissNotice
        )
    }
}
