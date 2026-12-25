package com.biliscript.android

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.Process
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import com.biliscript.android.model.MobileSettings
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.reader.applyResponsiveOrientation
import com.biliscript.android.ui.theme.avoidWindowFold
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliTouchIconButton
import org.json.JSONArray

internal const val EXTRA_THEME_MODE = "com.biliscript.android.EXTRA_THEME_MODE"
internal const val EXTRA_PALETTE = "com.biliscript.android.EXTRA_PALETTE"
private const val EXTRA_FONT_SCALE = "com.biliscript.android.EXTRA_FONT_SCALE"
internal const val EXTRA_MODE = "com.biliscript.android.EXTRA_MODE"

internal const val MODE_BROWSE = "browse"
internal const val MODE_LOGIN = "login"
internal const val MODE_CLEAR_ONLY = "clear_only"

internal const val EXTRA_RESULT_SESSDATA = "sessdata"
internal const val EXTRA_RESULT_BILI_JCT = "bili_jct"
internal const val EXTRA_RESULT_DEDE_USER_ID = "dede_user_id"
internal const val EXTRA_RESULT_DEDE_USER_ID_CK_MD5 = "dede_user_id_ck_md5"
internal const val EXTRA_RESULT_REFRESH_TOKEN = "refresh_token"
internal const val EXTRA_RESULT_BUVID3 = "buvid3"
internal const val EXTRA_RESULT_BUVID4 = "buvid4"

internal const val OFFICIAL_H5_LOGIN_URL = "https://passport.bilibili.com/h5-app/passport/login"
internal const val RESULT_BILI_RISK = android.app.Activity.RESULT_FIRST_USER

internal fun libraryEntry(page: String?): Uri? = when (page) {
    "watchlater" -> Uri.parse("https://www.bilibili.com/watchlater/")
    "space" -> Uri.parse("https://space.bilibili.com/")
    "history" -> Uri.parse("https://www.bilibili.com/account/history")
    else -> null
}

private fun Intent.withLibraryTheme(settings: MobileSettings): Intent =
    putExtra(EXTRA_THEME_MODE, settings.readerTheme.wireValue)
        .putExtra(EXTRA_PALETTE, settings.readerPalette.wireValue)
        .putExtra(EXTRA_FONT_SCALE, settings.readerFontSizeScale)

internal fun libraryIntent(
    context: Context,
    page: String,
    settings: MobileSettings
): Intent {
    val entry = requireNotNull(libraryEntry(page)) { "不支持的官方片单入口：$page" }
    return Intent(context, BiliLibraryActivity::class.java)
        .setData(entry)
        .putExtra(EXTRA_MODE, MODE_BROWSE)
        .withLibraryTheme(settings)
}

internal fun authLoginIntent(
    context: Context,
    settings: MobileSettings
): Intent = Intent(context, BiliLibraryActivity::class.java)
    .setData(Uri.parse(OFFICIAL_H5_LOGIN_URL))
    .putExtra(EXTRA_MODE, MODE_LOGIN)
    .withLibraryTheme(settings)

internal fun clearAuthWebDataIntent(context: Context): Intent =
    Intent(context, BiliLibraryActivity::class.java)
        .putExtra(EXTRA_MODE, MODE_CLEAR_ONLY)

internal data class LibraryTheme(
    val mode: ReaderThemeMode,
    val palette: ReaderPalette,
    val fontSizeScale: Int
)

internal fun resolveLibraryTheme(intent: Intent): LibraryTheme {
    val rawTheme = intent.getStringExtra(EXTRA_THEME_MODE)
    val rawPalette = intent.getStringExtra(EXTRA_PALETTE)
    val mode = if (rawTheme.isNullOrBlank()) ReaderThemeMode.SYSTEM else ReaderThemeMode.fromWire(rawTheme)
    val palette = if (rawPalette.isNullOrBlank()) ReaderPalette.FLYME else ReaderPalette.fromWire(rawPalette)
    return LibraryTheme(mode, palette, intent.getIntExtra(EXTRA_FONT_SCALE, ReaderFontScale.DEFAULT))
}

internal val libraryVideoId = Regex("""BV[A-Za-z0-9]{10}|av[1-9]\d{0,17}""")
private val playlist = Regex("""/list/(?:watchlater|(?:ml)?\d+)/?""")
private val videoPath = Regex("""/(?:video|medialist/play/[^/]+)/([^/]+)/?""")

internal fun libraryPage(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    val path = uri.encodedPath.orEmpty()
    val normalizedPath = path.trimEnd('/')
    return when (uri.encodedAuthority) {
        "space.bilibili.com", "passport.bilibili.com", "account.bilibili.com" -> true
        "www.bilibili.com", "m.bilibili.com" ->
            path == "/" ||
                normalizedPath == "/watchlater" ||
                normalizedPath == "/account/history" ||
                normalizedPath == "/history" ||
                path.startsWith("/space/")
        else -> false
    }
}

internal fun loginAllowedPage(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    return when (uri.encodedAuthority) {
        "passport.bilibili.com",
        "account.bilibili.com",
        "passport.biligame.com",
        "www.bilibili.com",
        "m.bilibili.com",
        "space.bilibili.com" -> true
        else -> false
    }
}

internal fun librarySelection(uri: Uri, userGesture: Boolean): String? {
    if (!userGesture || uri.scheme != "https") return null
    if (uri.encodedAuthority != "www.bilibili.com" && uri.encodedAuthority != "m.bilibili.com") return null
    val path = uri.encodedPath.orEmpty()
    val id = if (playlist.matches(path)) {
        uri.getQueryParameter("bvid")
            ?: (uri.getQueryParameter("oid") ?: uri.getQueryParameter("aid"))?.let { "av$it" }
    } else videoPath.matchEntire(path)?.groupValues?.get(1)
    return id?.takeIf(libraryVideoId::matches)
}

internal fun parseWebViewCookieString(raw: String?): Map<String, String> {
    if (raw.isNullOrBlank()) return emptyMap()
    val result = LinkedHashMap<String, String>()
    for (part in cleanCredential(raw).split(';')) {
        val eq = part.indexOf('=')
        if (eq <= 0) continue
        val name = part.substring(0, eq).trim()
        val value = cleanCredential(part.substring(eq + 1)).trim()
        if (name.isNotEmpty() && value.isNotEmpty()) {
            result[name] = value
        }
    }
    return result
}

private fun decodeJsStringResult(raw: String?): String? {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty() || trimmed == "null" || trimmed == "undefined") return null
    val parsed = runCatching { JSONArray("[$trimmed]").optString(0) }.getOrNull() ?: trimmed
    return cleanCredential(parsed).trim().ifEmpty { null }
}

// WebView 的数据目录必须在本进程首次使用 android.webkit 之前设置，且只能设置一次。
private object LibraryBrowser {
    init {
        WebView.setDataDirectorySuffix("bili_auth")
    }

    fun ensureSuffix() = Unit

    @SuppressLint("SetJavaScriptEnabled")
    fun create(activity: BiliLibraryActivity) = WebView(activity).apply {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
        }
    }
}

class BiliLibraryActivity : ComponentActivity() {
    private companion object {
        var activePickers = 0
    }

    private var browser: WebView? = null
    private val activeBrowser = mutableStateOf<WebView?>(null)
    private var loginHandedOff = false
    private var loginMode = false
    private var webDataCleared = false
    private var webDataCleanupPending = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        check(Application.getProcessName() == "$packageName:bili_auth")
        activePickers++

        val mode = intent.getStringExtra(EXTRA_MODE) ?: MODE_BROWSE
        if (mode == MODE_CLEAR_ONLY) {
            LibraryBrowser.ensureSuffix()
            wipeWebStorageAndFinish(resultOk = true)
            return
        }

        val isLoginMode = mode == MODE_LOGIN
        loginMode = isLoginMode
        val entry = if (isLoginMode) {
            intent.data?.takeIf(::loginAllowedPage) ?: Uri.parse(OFFICIAL_H5_LOGIN_URL)
        } else {
            intent.data?.takeIf(::libraryPage) ?: return finish()
        }
        applyResponsiveOrientation()
        val (themeMode, palette, fontSizeScale) = resolveLibraryTheme(intent)
        val pageTitle = when {
            isLoginMode -> "B 站官方网页登录"
            entry == libraryEntry("space") -> "个人空间 · 收藏与订阅"
            entry == libraryEntry("history") -> "观看历史"
            else -> "稍后再看"
        }

        val web = LibraryBrowser.create(this).apply {
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return request.url.scheme != "https"
                    if (isLoginMode) {
                        return !loginAllowedPage(request.url)
                    }
                    if (libraryPage(request.url)) return false
                    val video = librarySelection(request.url, request.hasGesture() && !request.isRedirect)
                    if (video != null) {
                        setResult(RESULT_OK, Intent().putExtra("video", video))
                        finish()
                    } else if (request.hasGesture()) {
                        notice("此页只支持官方片单和视频，请在片单中点选视频。")
                    }
                    return true
                }

                // 部分表单提交不会经过 shouldOverrideUrlLoading。
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    if (request.url.host.equals("api.bilibili.com", ignoreCase = true) &&
                        request.method != "GET" && request.method != "HEAD" && request.method != "OPTIONS"
                    ) return WebResourceResponse("text/plain", "UTF-8", null)
                    if (!request.isForMainFrame) return null
                    val allowed = if (isLoginMode) loginAllowedPage(request.url) else libraryPage(request.url)
                    if (allowed) return null
                    return WebResourceResponse("text/plain", "UTF-8", null)
                }

                override fun onReceivedHttpError(
                    view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse
                ) {
                    if (errorResponse.statusCode != 412 && errorResponse.statusCode != 429) return
                    val host = request.url.host.orEmpty()
                    if (host != "bilibili.com" && !host.endsWith(".bilibili.com")) return
                    if (loginHandedOff) return
                    loginHandedOff = true
                    view.stopLoading()
                    setResult(RESULT_BILI_RISK)
                    if (isLoginMode) clearLibrary() else finish()
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    if (isLoginMode) inspectLoginCookies(view)
                }

                override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                    super.doUpdateVisitedHistory(view, url, isReload)
                    if (isLoginMode) inspectLoginCookies(view)
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) {
                        notice(if (isLoginMode) "官方登录页加载失败，请检查网络后重试。" else "官方网页加载失败，请检查网络后重新打开片单。")
                    }
                }
            }
            loadUrl(entry.toString())
        }
        browser = web
        activeBrowser.value = web

        WindowCompat.enableEdgeToEdge(window)
        window.isNavigationBarContrastEnforced = true
        setContent {
            var showClearConfirm by remember { mutableStateOf(false) }

            BackHandler {
                val activeWeb = browser
                if (activeWeb != null && activeWeb.canGoBack()) {
                    activeWeb.goBack()
                } else {
                    closeBrowser()
                }
            }

            BiliScriptTheme(mode = themeMode, palette = palette, fontSizeScale = fontSizeScale) {
                SyncSystemBars(isDark = BiliScriptTheme.isDark)
                val colors = BiliScriptTheme.colors

                Surface(
                    modifier = Modifier
                        .fillMaxSize()
                        .avoidWindowFold()
                        .testTag("library_screen"),
                    color = colors.canvas
                ) {
                    Column(modifier = Modifier.fillMaxSize()) {
                        Surface(
                            color = colors.card,
                            tonalElevation = 0.dp,
                            shadowElevation = 0.dp
                        ) {
                            Column(
                                modifier = Modifier.windowInsetsPadding(
                                    WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
                                )
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(BiliScriptSpacing.detail),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    BiliTouchIconButton(
                                        onClick = { closeBrowser() },
                                        contentDescription = "关闭",
                                        modifier = Modifier.testTag("library_close_button")
                                    ) {
                                        Icon(
                                            painter = painterResource(R.drawable.ms_close),
                                            contentDescription = null
                                        )
                                    }
                                    Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                                    Text(
                                        text = pageTitle,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = colors.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier
                                            .weight(1f)
                                            .testTag("library_title")
                                    )
                                    Spacer(modifier = Modifier.width(BiliScriptSpacing.detail))
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier
                                            .heightIn(min = BiliScriptTouchMin)
                                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                            .clickable(
                                                role = Role.Button,
                                                onClick = { showClearConfirm = true }
                                            )
                                            .padding(horizontal = BiliScriptSpacing.item)
                                            .testTag("library_clear_button")
                                    ) {
                                        Text(
                                            text = "退出并清除",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = colors.danger
                                        )
                                    }
                                }
                                HorizontalDivider(color = colors.border, thickness = 1.dp)
                            }
                        }

                        val hostedWeb = activeBrowser.value
                        if (hostedWeb != null) {
                            AndroidView(
                                factory = { hostedWeb },
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth()
                                    .windowInsetsPadding(
                                        WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)
                                    )
                            )
                        } else {
                            Box(modifier = Modifier.weight(1f).fillMaxWidth())
                        }
                    }

                    if (showClearConfirm) {
                        BiliConfirmDialog(
                            title = "退出官方网页？",
                            message = "清除此应用内 B 站网页的登录状态和缓存，保留伴读记录。",
                            confirmLabel = "退出并清除",
                            onConfirm = {
                                showClearConfirm = false
                                clearLibrary()
                            },
                            onDismiss = { showClearConfirm = false },
                            destructive = true
                        )
                    }
                }
            }
        }
    }

    private fun inspectLoginCookies(view: WebView) {
        if (loginHandedOff) return
        val manager = CookieManager.getInstance()
        val combined = LinkedHashMap<String, String>()
        combined.putAll(parseWebViewCookieString(manager.getCookie("https://passport.bilibili.com")))
        combined.putAll(parseWebViewCookieString(manager.getCookie("https://www.bilibili.com")))
        val sessdata = combined["SESSDATA"]
        val biliJct = combined["bili_jct"]
        val dedeUserId = combined["DedeUserID"]
        if (sessdata.isNullOrBlank() || biliJct.isNullOrBlank() || dedeUserId.isNullOrBlank()) return

        loginHandedOff = true
        view.evaluateJavascript(
            "(function(){try{return window.localStorage.getItem('ac_time_value');}catch(e){return null;}})()"
        ) { rawRefreshToken ->
            if (isFinishing || isDestroyed) return@evaluateJavascript
            val refreshToken = decodeJsStringResult(rawRefreshToken)
            val resultIntent = Intent()
                .putExtra(EXTRA_RESULT_SESSDATA, sessdata)
                .putExtra(EXTRA_RESULT_BILI_JCT, biliJct)
                .putExtra(EXTRA_RESULT_DEDE_USER_ID, dedeUserId)
                .apply {
                    combined["DedeUserID__ckMd5"]?.let { putExtra(EXTRA_RESULT_DEDE_USER_ID_CK_MD5, it) }
                    refreshToken?.let { putExtra(EXTRA_RESULT_REFRESH_TOKEN, it) }
                    combined["buvid3"]?.let { putExtra(EXTRA_RESULT_BUVID3, it) }
                    combined["buvid4"]?.let { putExtra(EXTRA_RESULT_BUVID4, it) }
                }
            setResult(RESULT_OK, resultIntent)
            clearLibrary()
        }
    }

    private fun closeBrowser() {
        if (loginMode && !loginHandedOff) {
            clearLibrary()
        } else {
            finish()
        }
    }

    private fun clearLibrary() {
        val web = browser
        if (web != null) {
            web.stopLoading()
            web.clearHistory()
            web.clearCache(true)
            destroyBrowser()
        }
        wipeWebStorageAndFinish(resultOk = false)
    }

    private fun wipeWebStorageAndFinish(resultOk: Boolean) {
        wipeWebStorage {
            if (resultOk) setResult(RESULT_OK)
            finish()
        }
    }

    private fun wipeWebStorage(onComplete: () -> Unit) {
        if (webDataCleared) {
            onComplete()
            return
        }
        webDataCleared = true
        webDataCleanupPending = true
        WebStorage.getInstance().deleteAllData()
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies {
            cookies.flush()
            webDataCleanupPending = false
            onComplete()
        }
    }

    private fun destroyBrowser() {
        val web = browser ?: return
        browser = null
        activeBrowser.value = null
        (web.parent as? ViewGroup)?.removeView(web)
        web.destroy()
    }

    private fun notice(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyResponsiveOrientation(newConfig)
    }

    override fun onDestroy() {
        destroyBrowser()
        super.onDestroy()
        activePickers--
        if (loginMode && !webDataCleared && isFinishing && !isChangingConfigurations) {
            wipeWebStorage {}
        }
        if (!isFinishing || isChangingConfigurations || activePickers != 0) return
        // 等系统处理完 finish 的结果与销毁事务，若已重开片单则保留进程。
        Looper.myQueue().addIdleHandler {
            if (activePickers == 0 && !webDataCleanupPending) Process.killProcess(Process.myPid())
            false
        }
    }
}
