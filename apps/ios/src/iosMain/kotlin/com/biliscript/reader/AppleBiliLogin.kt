@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.UIKitInteropProperties
import androidx.compose.ui.viewinterop.UIKitView
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.*
import kotlinx.cinterop.ObjCSignatureOverride
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import platform.CoreGraphics.CGRectMake
import platform.Foundation.*
import platform.WebKit.*
import platform.darwin.NSObject

private const val LOGIN_URL = "https://passport.bilibili.com/h5-app/passport/login"
private val loginHosts = setOf(
    "passport.bilibili.com", "account.bilibili.com", "passport.biligame.com",
    "www.bilibili.com", "m.bilibili.com", "space.bilibili.com"
)

internal fun isBiliLoginPage(url: NSURL?): Boolean =
    url != null && url.scheme == "https" && url.user == null && url.password == null &&
        url.port == null && url.host?.lowercase() in loginHosts

internal fun webCredentials(cookies: List<NSHTTPCookie>): BiliCredentials? {
    val fields = mutableMapOf<String, String>()
    for (cookie in cookies) {
        if (cookie.domain.lowercase() !in setOf(".bilibili.com", "bilibili.com", "api.bilibili.com") ||
            cookie.path != "/" || (cookie.expiresDate?.timeIntervalSinceNow ?: 1.0) <= 0.0) continue
        if (cookie.name !in setOf("DedeUserID", "SESSDATA", "bili_jct", "buvid3", "buvid4")) continue
        val previous = fields.put(cookie.name, cookie.value)
        if (previous != null && previous != cookie.value) return null
    }
    return BiliCredentials.login(fields)
}

private class LoginPage : NSObject(), WKNavigationDelegateProtocol {
    private val store = WKWebsiteDataStore.nonPersistentDataStore()
    private val view = WKWebView(
        frame = CGRectMake(0.0, 0.0, 0.0, 0.0),
        configuration = WKWebViewConfiguration().apply {
            websiteDataStore = store
            preferences.javaScriptCanOpenWindowsAutomatically = false
        }
    )
    var failed by mutableStateOf(false)
        private set
    var limited by mutableStateOf(false)
        private set

    fun open(): WKWebView {
        failed = false
        view.navigationDelegate = this
        view.loadRequest(NSURLRequest.requestWithURL(checkNotNull(NSURL.URLWithString(LOGIN_URL))))
        return view
    }

    override fun webView(
        webView: WKWebView, decidePolicyForNavigationAction: WKNavigationAction,
        decisionHandler: (WKNavigationActionPolicy) -> Unit
    ) {
        val action = decidePolicyForNavigationAction
        val frame = action.targetFrame
        val url = action.request.URL
        val allowed = !limited && frame != null && url?.scheme == "https" && url.user == null &&
            url.password == null && url.port == null && (!frame.mainFrame || isBiliLoginPage(url))
        decisionHandler(if (allowed) WKNavigationActionPolicy.WKNavigationActionPolicyAllow
            else WKNavigationActionPolicy.WKNavigationActionPolicyCancel)
    }

    override fun webView(
        webView: WKWebView, decidePolicyForNavigationResponse: WKNavigationResponse,
        decisionHandler: (WKNavigationResponsePolicy) -> Unit
    ) {
        val response = decidePolicyForNavigationResponse.response as? NSHTTPURLResponse
        if (response?.statusCode == 412L || response?.statusCode == 429L) limited = true
        val allowed = !limited && response?.URL?.scheme == "https" &&
            (!decidePolicyForNavigationResponse.forMainFrame || isBiliLoginPage(response.URL))
        decisionHandler(if (allowed) WKNavigationResponsePolicy.WKNavigationResponsePolicyAllow
            else WKNavigationResponsePolicy.WKNavigationResponsePolicyCancel)
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailNavigation: WKNavigation?, withError: NSError) {
        if (withError.code != NSURLErrorCancelled) failed = true
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailProvisionalNavigation: WKNavigation?, withError: NSError) {
        if (withError.code != NSURLErrorCancelled) failed = true
    }

    override fun webViewWebContentProcessDidTerminate(webView: WKWebView) {
        failed = true
    }

    suspend fun credentials(): BiliCredentials? {
        if (limited || !isBiliLoginPage(view.URL)) return null
        val result = CompletableDeferred<BiliCredentials?>()
        store.httpCookieStore.getAllCookies { cookies ->
            result.complete(webCredentials(cookies.orEmpty().filterIsInstance<NSHTTPCookie>()))
        }
        return withTimeoutOrNull(5_000) { result.await() }
    }

    fun close() {
        view.navigationDelegate = null
        view.stopLoading()
    }
}

@Composable
internal fun AppleBiliWebLogin(account: AppleBiliAccount, onBack: () -> Unit) {
    val page = remember { LoginPage() }
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    BiliSubpageScaffold(
        title = "B 站官方网页登录", isScrolled = false,
        onBack = onBack, backButtonTestTag = "bili_login_back",
        modifier = Modifier.testTag("bili_login_screen")
    ) { top ->
        Column(Modifier.fillMaxSize().padding(top = top, bottom = LocalBottomOverlayPadding.current).imePadding()) {
            UIKitView(
                factory = page::open,
                modifier = Modifier.fillMaxWidth().weight(1f),
                onRelease = { page.close() },
                properties = UIKitInteropProperties(isNativeAccessibilityEnabled = true)
            )
            Column(
                Modifier.fillMaxWidth().padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.related),
                verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.related)
            ) {
                val message = when {
                    page.limited -> "B 站暂时限制登录，请稍后重新打开。"
                    page.failed -> "官方登录页加载失败，请检查网络后重试。"
                    else -> error
                }
                Text(
                    text = message ?: "在官方网页完成登录后，确认将只读凭据存入本机钥匙串，用于读取 B 站字幕和个人片单。",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (message == null) BiliScriptTheme.colors.textSecondary else BiliScriptTheme.colors.danger
                )
                BiliPrimaryButton(
                    text = if (page.failed) "重新加载" else "确认并保存登录",
                    enabled = !busy && !page.limited,
                    busy = busy,
                    onClick = {
                        if (page.failed) page.open() else {
                            busy = true
                            error = null
                            scope.launch {
                                try {
                                    val credentials = page.credentials()
                                    error = if (credentials == null) "尚未检测到登录凭据，请先在官方网页完成登录。"
                                        else account.login(credentials)
                                    if (error == null) onBack()
                                } finally {
                                    busy = false
                                }
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth().testTag("bili_login_confirm")
                )
            }
        }
    }
}
