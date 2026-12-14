package com.biliscript.android

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.content.Intent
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
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.navigation.SyncSystemBars
import com.biliscript.android.ui.theme.BiliConfirmDialog
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliTouchIconButton

internal const val EXTRA_THEME_MODE = "com.biliscript.android.EXTRA_THEME_MODE"
internal const val EXTRA_PALETTE = "com.biliscript.android.EXTRA_PALETTE"

internal fun libraryEntry(page: String?): Uri? = when (page) {
    "watchlater" -> Uri.parse("https://www.bilibili.com/watchlater/")
    "space" -> Uri.parse("https://space.bilibili.com/")
    else -> null
}

internal fun libraryIntent(
    context: Context,
    page: String,
    themeMode: ReaderThemeMode,
    palette: ReaderPalette
): Intent {
    val entry = requireNotNull(libraryEntry(page)) { "不支持的官方片单入口：$page" }
    return Intent(context, BiliLibraryActivity::class.java)
        .setData(entry)
        .putExtra(EXTRA_THEME_MODE, themeMode.wireValue)
        .putExtra(EXTRA_PALETTE, palette.wireValue)
}

internal fun resolveLibraryTheme(
    intent: Intent,
    fallback: UiBootstrapState
): Pair<ReaderThemeMode, ReaderPalette> {
    val rawTheme = intent.getStringExtra(EXTRA_THEME_MODE) ?: fallback.readerTheme
    val rawPalette = intent.getStringExtra(EXTRA_PALETTE) ?: fallback.readerPalette
    return ReaderThemeMode.fromWire(rawTheme) to ReaderPalette.fromWire(rawPalette)
}

internal val libraryVideoId = Regex("""BV[A-Za-z0-9]{10}|av[1-9]\d{0,17}""")
private val playlist = Regex("""/list/(?:watchlater|(?:ml)?\d+)/?""")
private val videoPath = Regex("""/(?:video|medialist/play/[^/]+)/([^/]+)/?""")

internal fun libraryPage(uri: Uri): Boolean {
    if (uri.scheme != "https") return false
    val path = uri.encodedPath.orEmpty()
    return when (uri.encodedAuthority) {
        "space.bilibili.com", "passport.bilibili.com", "account.bilibili.com" -> true
        "www.bilibili.com", "m.bilibili.com" ->
            path == "/" || path.trimEnd('/') == "/watchlater" || path.startsWith("/space/")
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

// WebView 的数据目录必须在本进程首次使用 android.webkit 之前设置，且只能设置一次。
private object LibraryBrowser {
    init {
        WebView.setDataDirectorySuffix("bili_auth")
    }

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

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        check(Application.getProcessName() == "$packageName:bili_auth")
        activePickers++
        val entry = intent.data?.takeIf(::libraryPage) ?: return finish()
        val (themeMode, palette) = resolveLibraryTheme(intent, UiBootstrapPrefs(this).read())
        val pageTitle = if (entry == libraryEntry("space")) "个人空间 · 收藏与订阅" else "稍后再看"

        val web = LibraryBrowser.create(this).apply {
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (!request.isForMainFrame) return request.url.scheme != "https"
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
                    if (!request.isForMainFrame || libraryPage(request.url)) return null
                    return WebResourceResponse("text/plain", "UTF-8", null)
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) notice("官方网页加载失败，请检查网络后重新打开片单。")
                }
            }
            loadUrl(entry.toString())
        }
        browser = web
        activeBrowser.value = web

        enableEdgeToEdge()
        setContent {
            var showClearConfirm by remember { mutableStateOf(false) }

            BackHandler {
                val activeWeb = browser
                if (activeWeb != null && activeWeb.canGoBack()) {
                    activeWeb.goBack()
                } else {
                    finish()
                }
            }

            BiliScriptTheme(mode = themeMode, palette = palette) {
                SyncSystemBars(isDark = BiliScriptTheme.isDark)
                val colors = BiliScriptTheme.colors

                Surface(
                    modifier = Modifier
                        .fillMaxSize()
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
                                    WindowInsets.statusBars
                                        .union(WindowInsets.displayCutout)
                                        .only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
                                )
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = BiliScriptSpacing.xs, vertical = BiliScriptSpacing.xs),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    BiliTouchIconButton(
                                        onClick = { if (browser != null) finish() },
                                        contentDescription = "关闭",
                                        modifier = Modifier.testTag("library_close_button")
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Close,
                                            contentDescription = null
                                        )
                                    }
                                    Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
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
                                    Spacer(modifier = Modifier.width(BiliScriptSpacing.xs))
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier
                                            .heightIn(min = BiliScriptTouchMin)
                                            .clip(RoundedCornerShape(BiliScriptRadius.sm))
                                            .clickable(
                                                role = Role.Button,
                                                onClick = { showClearConfirm = true }
                                            )
                                            .padding(horizontal = BiliScriptSpacing.md)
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
                                        WindowInsets.navigationBars
                                            .union(WindowInsets.ime)
                                            .only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)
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

    private fun clearLibrary() {
        val web = browser ?: return
        web.stopLoading()
        web.clearHistory()
        web.clearCache(true)
        destroyBrowser()
        WebStorage.getInstance().deleteAllData()
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies {
            cookies.flush()
            finish()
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

    override fun onDestroy() {
        destroyBrowser()
        super.onDestroy()
        activePickers--
        if (!isFinishing || isChangingConfigurations || activePickers != 0) return
        // 等系统处理完 finish 的结果与销毁事务，若已重开片单则保留进程。
        Looper.myQueue().addIdleHandler {
            if (activePickers == 0) Process.killProcess(Process.myPid())
            false
        }
    }
}
