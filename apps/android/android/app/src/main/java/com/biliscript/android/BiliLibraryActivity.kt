package com.biliscript.android

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.Process
import android.view.Gravity
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

internal fun libraryEntry(page: String?): Uri? = when (page) {
    "watchlater" -> Uri.parse("https://www.bilibili.com/watchlater/")
    "space" -> Uri.parse("https://space.bilibili.com/")
    else -> null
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

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        check(Application.getProcessName() == "$packageName:bili_auth")
        activePickers++
        val entry = intent.data?.takeIf(::libraryPage) ?: return finish()
        val web = LibraryBrowser.create(this)
        browser = web
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(toolbar(), MATCH_PARENT, WRAP_CONTENT)
            addView(web, MATCH_PARENT, MATCH_PARENT)
        }
        ViewCompat.setOnApplyWindowInsetsListener(layout) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(layout)
        onBackPressedDispatcher.addCallback(this) {
            if (browser == null) return@addCallback
            if (web.canGoBack()) web.goBack() else finish()
        }
        web.webViewClient = object : WebViewClient() {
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
        web.loadUrl(entry.toString())
    }

    private fun toolbar() = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        addView(Button(context).apply {
            text = "关闭"
            setOnClickListener { if (browser != null) finish() }
        })
        addView(TextView(context).apply {
            text = if (intent.data == libraryEntry("space")) "个人空间 · 收藏与订阅" else "稍后再看"
            gravity = Gravity.CENTER
        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        addView(Button(context).apply {
            text = "退出并清除"
            setOnClickListener {
                AlertDialog.Builder(context)
                    .setTitle("退出官方网页？")
                    .setMessage("清除此应用内 B 站网页的登录状态和缓存，保留伴读记录。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton("退出并清除") { _, _ -> clearLibrary() }
                    .show()
            }
        })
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
