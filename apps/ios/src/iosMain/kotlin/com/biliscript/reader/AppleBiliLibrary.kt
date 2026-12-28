@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.UIKitInteropProperties
import androidx.compose.ui.viewinterop.UIKitView
import com.biliscript.mobile.navigation.LocalBottomOverlayPadding
import com.biliscript.mobile.theme.*
import kotlinx.cinterop.ObjCSignatureOverride
import platform.CoreGraphics.CGRectMake
import platform.Foundation.*
import platform.WebKit.*
import platform.darwin.NSObject

private const val loadError = "无法加载官方片单，请检查网络或在系统中打开。"

private class LibraryBrowser(
    private val page: LibraryPage, normalizeLink: (String) -> String?, private val onOpenVideo: (String) -> Unit
) : NSObject(), WKNavigationDelegateProtocol {
    private val navigation = BiliLibraryNavigation(normalizeLink)
    private val view = WKWebView(
        frame = CGRectMake(0.0, 0.0, 0.0, 0.0),
        configuration = WKWebViewConfiguration().apply {
            websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore()
            preferences.javaScriptCanOpenWindowsAutomatically = false
        }
    )
    var notice by mutableStateOf<String?>(null)
    var limited by mutableStateOf(false)
        private set

    fun open(): WKWebView {
        view.navigationDelegate = this
        view.allowsLinkPreview = false
        view.loadRequest(NSURLRequest.requestWithURL(checkNotNull(NSURL.URLWithString(page.official))))
        return view
    }

    fun back(close: () -> Unit) {
        if (limited || !view.canGoBack || view.goBack() == null) close()
    }

    fun stop() {
        navigation.close()
        view.stopLoading()
    }

    override fun webView(
        webView: WKWebView, decidePolicyForNavigationAction: WKNavigationAction,
        decisionHandler: (WKNavigationActionPolicy) -> Unit
    ) {
        val action = decidePolicyForNavigationAction
        val activated = action.navigationType == WKNavigationTypeLinkActivated
        val route = if (action.shouldPerformDownload) LibraryRoute.Cancel else navigation.route(
            action.request.URL?.absoluteString, action.request.HTTPMethod, webView.URL?.absoluteString,
            action.sourceFrame.mainFrame, action.targetFrame?.mainFrame, activated
        )
        decisionHandler(if (route == LibraryRoute.Allow) WKNavigationActionPolicy.WKNavigationActionPolicyAllow
            else WKNavigationActionPolicy.WKNavigationActionPolicyCancel)
        when (route) {
            is LibraryRoute.Selected -> {
                stop()
                onOpenVideo(route.link)
            }
            LibraryRoute.Cancel -> if (activated && !limited) notice = "请在官方片单中点选视频。"
            LibraryRoute.Allow -> if (action.targetFrame?.mainFrame == true) notice = null
        }
    }

    override fun webView(
        webView: WKWebView, decidePolicyForNavigationResponse: WKNavigationResponse,
        decisionHandler: (WKNavigationResponsePolicy) -> Unit
    ) {
        val response = decidePolicyForNavigationResponse.response as? NSHTTPURLResponse
        val code = response?.statusCode
        if (code == 412L || code == 429L) limited = true
        val allowed = !limited && code != null && code in 200L..399L && decidePolicyForNavigationResponse.canShowMIMEType &&
            navigation.acceptsDocument(response.URL?.absoluteString)
        decisionHandler(if (allowed) WKNavigationResponsePolicy.WKNavigationResponsePolicyAllow
            else WKNavigationResponsePolicy.WKNavigationResponsePolicyCancel)
        if (limited) stop()
        else if (!allowed && decidePolicyForNavigationResponse.forMainFrame) notice = loadError
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailNavigation: WKNavigation?, withError: NSError) {
        if (withError.code != NSURLErrorCancelled) notice = loadError
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailProvisionalNavigation: WKNavigation?, withError: NSError) {
        if (withError.code != NSURLErrorCancelled) notice = loadError
    }

    override fun webViewWebContentProcessDidTerminate(webView: WKWebView) { notice = loadError }
}

@Composable
internal fun AppleBiliLibrary(
    page: LibraryPage, normalizeLink: (String) -> String?, onClose: () -> Unit, onOpenVideo: (String) -> Unit
) {
    val uri = LocalUriHandler.current
    val selected by rememberUpdatedState(onOpenVideo)
    val browser = remember(page) { LibraryBrowser(page, normalizeLink) { selected(it) } }
    val close = {
        browser.stop()
        onClose()
    }
    val back = { browser.back(close) }
    AppleBack(true, back)
    BiliSubpageScaffold(
        title = page.title, isScrolled = false, modifier = Modifier.testTag("library_screen"),
        onBack = back, backButtonTestTag = "library_back_button",
        trailing = {
            BiliFloatingNavCircleButton(
                onClick = close, contentDescription = "关闭", icon = ReaderIcons.close,
                modifier = Modifier.testTag("library_close_button")
            )
        }
    ) { top ->
        val bounds = Modifier.fillMaxSize().padding(top = top, bottom = LocalBottomOverlayPadding.current).imePadding()
        if (browser.limited) {
            Box(bounds.padding(horizontal = BiliScriptTheme.pageGutter), contentAlignment = Alignment.Center) {
                Text("B 站暂时限制访问，请关闭片单，稍后重试。", color = BiliScriptTheme.colors.danger)
            }
            return@BiliSubpageScaffold
        }
        Column(bounds) {
            UIKitView(
                factory = browser::open,
                modifier = Modifier.fillMaxWidth().weight(1f),
                onRelease = {
                    browser.stop()
                    it.navigationDelegate = null
                },
                properties = UIKitInteropProperties(isNativeAccessibilityEnabled = true)
            )
            Row(
                Modifier.fillMaxWidth().padding(horizontal = BiliScriptTheme.pageGutter, vertical = BiliScriptSpacing.detail),
                verticalAlignment = Alignment.CenterVertically
            ) {
                val error = browser.notice
                Text(
                    error ?: "网页登录仅本次有效，点选视频返回伴读。",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (error == null) BiliScriptTheme.colors.textSecondary else BiliScriptTheme.colors.danger,
                    modifier = Modifier.weight(1f)
                )
                BiliTouchIconButton(
                    onClick = {
                        runCatching { uri.openUri(page.official) }.onFailure { browser.notice = "无法打开官方片单，请稍后重试。" }
                    },
                    contentDescription = "在系统中打开官方片单", modifier = Modifier.testTag("library_open_external")
                ) { Icon(ReaderIcons.openInNew, contentDescription = null) }
            }
        }
    }
}
