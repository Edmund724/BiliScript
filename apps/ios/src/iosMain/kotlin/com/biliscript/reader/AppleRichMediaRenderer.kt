@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.window.DialogProperties
import com.biliscript.mobile.richmedia.LatexRichMediaRenderer
import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaKind
import com.biliscript.mobile.richmedia.RichMediaRenderState
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import com.biliscript.mobile.richmedia.renderPayload
import kotlinx.cinterop.ObjCSignatureOverride
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import org.jetbrains.skia.Image
import platform.CoreGraphics.CGRectMake
import platform.Foundation.NSError
import platform.UIKit.UIImage
import platform.UIKit.UIImagePNGRepresentation
import platform.WebKit.*
import platform.darwin.NSObject
import platform.posix.memcpy

private const val MAX_WIDTH = 2400
private const val MAX_HEIGHT = 4096

internal object AppleRichMediaRenderer : LatexRichMediaRenderer() {
    override val fullscreenProperties = DialogProperties(usePlatformDefaultWidth = false)
    private val captures = Mutex()

    @Composable
    override fun snapshot(
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): RichMediaRenderState {
        if (!spec.closed || spec.kind == RichMediaKind.MATH || spec.source.isBlank()) return RichMediaRenderState.Failed
        val width = widthPx.coerceIn(120, MAX_WIDTH)
        val scale = LocalDensity.current.density.toDouble()
        var state by remember(spec, width, scale, theme) {
            mutableStateOf<RichMediaRenderState>(RichMediaRenderState.Loading)
        }
        LaunchedEffect(spec, width, scale, theme) {
            val bitmap = try {
                captures.withLock {
                    withTimeoutOrNull(12_000L) {
                        val rules = networkBlocker.await() ?: return@withTimeoutOrNull null
                        SnapshotPage(width / scale, rules).capture(spec.renderPayload(width, theme))
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            state = bitmap?.let(RichMediaRenderState::Ready) ?: RichMediaRenderState.Failed
        }
        return state
    }
}

// 只复用静态资源和固定阻断规则。每个图形都使用新页面及独立的非持久数据存储。
private val networkBlocker by lazy {
    val result = CompletableDeferred<WKContentRuleList?>()
    val store = WKContentRuleListStore.defaultStore()
    if (store == null) result.complete(null) else {
        store.compileContentRuleListForIdentifier(
            "BiliScriptLocalGraphics",
            """[{"trigger":{"url-filter":"^[a-z]+://"},"action":{"type":"block"}}]"""
        ) { rules, _ -> result.complete(rules) }
    }
    result
}

private val pageHtml by lazy { sampleBytes("rich-media.html").decodeToString() }
private val renderScript by lazy {
    """
    (() => {
    ${sampleBytes("rich-media.js").decodeToString()}
    })();
    return new Promise(resolve => {
        window.BiliScriptRichMediaHost = {
            onBlockRendered(id, width, height, error) {
                resolve(error ? null : JSON.stringify([width, height, window.devicePixelRatio]));
            }
        };
        window.__biliscriptRenderBlock("snapshot", mediaPayload);
    });
    """
}

private class SnapshotPage(width: Double, rules: WKContentRuleList) : NSObject(), WKNavigationDelegateProtocol {
    private val ready = CompletableDeferred<Boolean>()
    private var initialNavigation = true
    private val view = WKWebView(
        frame = CGRectMake(0.0, 0.0, width, width),
        configuration = WKWebViewConfiguration().apply {
            websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore()
            defaultWebpagePreferences.allowsContentJavaScript = false
            preferences.javaScriptCanOpenWindowsAutomatically = false
            userContentController.addContentRuleList(rules)
        }
    )

    override fun webView(
        webView: WKWebView,
        decidePolicyForNavigationAction: WKNavigationAction,
        decisionHandler: (WKNavigationActionPolicy) -> Unit
    ) {
        val action = decidePolicyForNavigationAction
        val local = initialNavigation && action.targetFrame?.mainFrame == true &&
            action.request.URL?.absoluteString == "about:blank"
        initialNavigation = false
        decisionHandler(if (local) WKNavigationActionPolicy.WKNavigationActionPolicyAllow
            else WKNavigationActionPolicy.WKNavigationActionPolicyCancel)
    }

    override fun webView(webView: WKWebView, didFinishNavigation: WKNavigation?) {
        ready.complete(true)
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailProvisionalNavigation: WKNavigation?, withError: NSError) {
        ready.complete(false)
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailNavigation: WKNavigation?, withError: NSError) {
        ready.complete(false)
    }

    override fun webViewWebContentProcessDidTerminate(webView: WKWebView) {
        ready.complete(false)
    }

    suspend fun capture(payload: String): ImageBitmap? {
        view.navigationDelegate = this
        try {
            view.loadHTMLString(pageHtml, baseURL = null) ?: return null
            if (!ready.await()) return null
            // 用户文本只经过 WebKit 的 arguments，脚本来自构建期校验过的本地包。
            val measured = CompletableDeferred<String?>()
            view.callAsyncJavaScript(
                renderScript, mapOf<Any?, String>("mediaPayload" to payload), null,
                WKContentWorld.worldWithName("BiliScriptGraphics")
            ) { result, _ -> measured.complete(result as? String) }
            val size = Json.decodeFromString<List<Double>>(measured.await() ?: return null)
            if (size.size != 3) return null
            val (width, height, scale) = size
            if (width !in 1.0..MAX_WIDTH.toDouble() || height !in 1.0..MAX_HEIGHT.toDouble() ||
                !scale.isFinite() || scale <= 0) return null

            val rect = CGRectMake(0.0, 0.0, width / scale, height / scale)
            view.setFrame(rect)
            view.layoutIfNeeded()
            val pixels = CompletableDeferred<UIImage?>()
            view.takeSnapshotWithConfiguration(WKSnapshotConfiguration().apply {
                this.rect = rect
                afterScreenUpdates = true
            }) { image, _ -> pixels.complete(image) }
            val image = pixels.await() ?: return null
            return withContext(Dispatchers.Default) {
                val data = UIImagePNGRepresentation(image) ?: return@withContext null
                if (data.length !in 1uL..Int.MAX_VALUE.toULong()) return@withContext null
                val bytes = ByteArray(data.length.toInt())
                bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
                Image.makeFromEncoded(bytes).toComposeImageBitmap()
            }
        } finally {
            view.navigationDelegate = null
            view.stopLoading()
        }
    }
}
