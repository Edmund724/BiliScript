package com.biliscript.android.ui.richmedia

import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaKind
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import android.annotation.SuppressLint
import android.content.ComponentCallbacks2
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

private data class BlockRenderOutcome(
    val width: Int,
    val height: Int,
    val errorMessage: String
)

object RichMediaSandboxEngine {
    const val MAX_CAPTURE_WIDTH_PX = 2400
    const val MAX_CAPTURE_HEIGHT_PX = 4096
    private const val MIN_CAPTURE_EDGE_PX = 16
    private const val WEBVIEW_READY_TIMEOUT_MS = 10_000L
    private const val RENDER_TIMEOUT_MS = 12_000L
    private const val VISUAL_COMMIT_TIMEOUT_MS = 140L

    val cache: RichMediaSnapshotCache = RichMediaSnapshotCache.Default

    private val engineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val renderMutex = Mutex()
    private val slowDrawEnabled = AtomicBoolean(false)
    private val requestSeq = AtomicLong(0L)
    private val visualCommitSeq = AtomicLong(0L)
    private val blockedExternalCount = AtomicInteger(0)
    private val rendersExecuted = AtomicInteger(0)
    private val cacheHits = AtomicInteger(0)

    private val pendingRenders = ConcurrentHashMap<String, CompletableDeferred<BlockRenderOutcome>>()

    @Volatile
    private var sandboxWebView: WebView? = null

    @Volatile
    private var assetLoader: WebViewAssetLoader? = null

    @Volatile
    private var readyDeferred: CompletableDeferred<Unit>? = null

    val blockedExternalRequests: Int
        get() = blockedExternalCount.get()

    val renderCount: Int
        get() = rendersExecuted.get()

    val cacheHitCount: Int
        get() = cacheHits.get()

    fun resetMetricsForTest() {
        blockedExternalCount.set(0)
        rendersExecuted.set(0)
        cacheHits.set(0)
    }

    fun onTrimMemory(level: Int) {
        cache.clear()
        if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            engineScope.launch {
                if (renderMutex.tryLock()) {
                    try {
                        teardownWebViewOnMain()
                    } finally {
                        renderMutex.unlock()
                    }
                }
            }
        }
    }

    suspend fun renderSnapshot(
        context: Context,
        spec: RichMediaBlockSpec,
        widthPx: Int,
        theme: RichMediaThemeSnapshot
    ): Result<Bitmap> {
        if (spec.kind == RichMediaKind.MATH) {
            return Result.failure(IllegalArgumentException("Math is rendered by Compose"))
        }
        if (!spec.closed) {
            return Result.failure(IllegalStateException("Unclosed rich-media block cannot be rendered"))
        }
        if (spec.source.isBlank()) {
            return Result.failure(IllegalArgumentException("Rich-media source is empty"))
        }

        val safeWidthPx = widthPx.coerceIn(120, MAX_CAPTURE_WIDTH_PX)
        val cacheKey = cache.buildCacheKey(spec, safeWidthPx, theme)
        cache.get(cacheKey)?.let { cached ->
            cacheHits.incrementAndGet()
            return Result.success(cached)
        }

        val appContext = context.applicationContext
        return withContext(Dispatchers.Default) {
            renderMutex.withLock {
                cache.get(cacheKey)?.let { cached ->
                    cacheHits.incrementAndGet()
                    return@withLock Result.success(cached)
                }

                try {
                    val webView = ensureReadyWebView(appContext)
                    val requestId = "rm-${requestSeq.incrementAndGet()}"
                    val outcomeDeferred = CompletableDeferred<BlockRenderOutcome>()
                    pendingRenders[requestId] = outcomeDeferred

                    val backgroundColor = parseCssColor(theme.cardHex, if (theme.isDark) 0xFF181B1F.toInt() else 0xFFFFFFFF.toInt())
                    val payload = JSONObject().apply {
                        put("kind", spec.kind.wireName())
                        put("source", spec.source)
                        put("maxWidthPx", safeWidthPx)
                        put("theme", theme.toJsonObject())
                    }

                    try {
                        withContext(Dispatchers.Main) {
                            webView.onResume()
                            val initialHeightPx = safeWidthPx.coerceIn(600, 1400)
                            webView.setBackgroundColor(backgroundColor)
                            layoutOffscreen(webView, safeWidthPx, initialHeightPx)
                            val script =
                                "window.__biliscriptRenderBlock(${JSONObject.quote(requestId)}, ${JSONObject.quote(payload.toString())});"
                            webView.evaluateJavascript(script, null)
                        }

                        val outcome = withTimeout(RENDER_TIMEOUT_MS) { outcomeDeferred.await() }
                        if (outcome.errorMessage.isNotBlank()) {
                            throw IllegalStateException(outcome.errorMessage)
                        }

                        val targetW = outcome.width.coerceIn(MIN_CAPTURE_EDGE_PX, MAX_CAPTURE_WIDTH_PX)
                        val targetH = outcome.height.coerceIn(MIN_CAPTURE_EDGE_PX, MAX_CAPTURE_HEIGHT_PX)
                        val bitmap = captureWebViewBitmap(webView, targetW, targetH, backgroundColor)
                        cache.put(cacheKey, bitmap)
                        rendersExecuted.incrementAndGet()
                        Result.success(bitmap)
                    } finally {
                        pendingRenders.remove(requestId)
                        withContext(NonCancellable + Dispatchers.Main) {
                            if (sandboxWebView === webView) {
                                val _ = runCatching { webView.onPause() }
                            }
                        }
                    }
                } catch (timeout: TimeoutCancellationException) {
                    coroutineContext.ensureActive()
                    Result.failure(timeout)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Throwable) {
                    Result.failure(error)
                }
            }
        }
    }

    fun destroy() {
        engineScope.launch {
            teardownWebViewOnMain()
        }
    }

    internal fun interceptRequest(context: Context, uri: Uri?): WebResourceResponse {
        val loader = ensureAssetLoader(context.applicationContext)
        if (RichMediaUrlPolicy.isAllowedLocalAsset(uri)) {
            return loader.shouldInterceptRequest(uri!!) ?: blockedResponse()
        }
        blockedExternalCount.incrementAndGet()
        return blockedResponse()
    }

    private fun ensureAssetLoader(appContext: Context): WebViewAssetLoader {
        val existing = assetLoader
        if (existing != null) return existing
        val created = WebViewAssetLoader.Builder()
            .setDomain(RichMediaUrlPolicy.ALLOWED_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(appContext))
            .build()
        assetLoader = created
        return created
    }

    private suspend fun ensureReadyWebView(appContext: Context): WebView {
        val deferred = withContext(Dispatchers.Main) {
            ensureWebViewStarted(appContext)
        }
        withTimeout(WEBVIEW_READY_TIMEOUT_MS) {
            deferred.await()
        }
        return withContext(Dispatchers.Main) {
            sandboxWebView ?: throw IllegalStateException("Rich-media sandbox WebView unavailable")
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureWebViewStarted(appContext: Context): CompletableDeferred<Unit> {
        val existingView = sandboxWebView
        val existingReady = readyDeferred
        if (existingView != null && existingReady != null && !existingReady.isCancelled) {
            return existingReady
        }

        if (slowDrawEnabled.compareAndSet(false, true)) {
            val _ = runCatching { WebView.enableSlowWholeDocumentDraw() }
        }

        val ready = CompletableDeferred<Unit>()
        readyDeferred = ready
        ensureAssetLoader(appContext)

        val webView = WebView(appContext)
        webView.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
        webView.setBackgroundColor(AndroidColor.TRANSPARENT)
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.overScrollMode = View.OVER_SCROLL_NEVER

        webView.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            blockNetworkLoads = true
            blockNetworkImage = true
            domStorageEnabled = false
            @Suppress("DEPRECATION")
            databaseEnabled = false
            setSupportMultipleWindows(false)
            cacheMode = WebSettings.LOAD_NO_CACHE
            textZoom = 100
            useWideViewPort = false
            loadWithOverviewMode = false
            builtInZoomControls = false
            displayZoomControls = false
        }

        webView.addJavascriptInterface(SandboxJsBridge(ready), "BiliScriptRichMediaHost")

        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                result?.cancel()
                return true
            }

            override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                result?.cancel()
                return true
            }

            override fun onJsPrompt(
                view: WebView?,
                url: String?,
                message: String?,
                defaultValue: String?,
                result: JsPromptResult?
            ): Boolean {
                result?.cancel()
                return true
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse = interceptRequest(appContext, request.url)

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                if (!RichMediaUrlPolicy.isAllowedInitialNavigation(request.url)) {
                    blockedExternalCount.incrementAndGet()
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (url == RichMediaUrlPolicy.ENTRY_URL && !ready.isCompleted) {
                    view.evaluateJavascript("Boolean(window.__biliscriptRichMediaReady)") { value ->
                        if (value == "true") {
                            ready.complete(Unit)
                        }
                    }
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail
            ): Boolean {
                teardownWebViewOnMain()
                return true
            }
        }

        sandboxWebView = webView
        layoutOffscreen(webView, 1080, 800)
        webView.onResume()
        webView.resumeTimers()
        webView.loadUrl(RichMediaUrlPolicy.ENTRY_URL)
        return ready
    }

    private fun teardownWebViewOnMain() {
        val current = sandboxWebView
        sandboxWebView = null
        readyDeferred?.cancel()
        readyDeferred = null
        for ((_, deferred) in pendingRenders) {
            deferred.completeExceptionally(IllegalStateException("Rich-media sandbox reset"))
        }
        pendingRenders.clear()
        if (current != null) {
            val _ = runCatching {
                current.stopLoading()
                current.removeJavascriptInterface("BiliScriptRichMediaHost")
                current.destroy()
            }
        }
    }

    private fun layoutOffscreen(webView: WebView, widthPx: Int, heightPx: Int) {
        val widthSpec = View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY)
        val heightSpec = View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY)
        webView.measure(widthSpec, heightSpec)
        webView.layout(0, 0, widthPx, heightPx)
    }

    private suspend fun captureWebViewBitmap(
        webView: WebView,
        widthPx: Int,
        heightPx: Int,
        backgroundColor: Int
    ): Bitmap {
        withContext(Dispatchers.Main) {
            layoutOffscreen(webView, widthPx, heightPx)
            webView.scrollTo(0, 0)
            webView.invalidate()
        }

        val bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        for (attempt in 0 until 4) {
            awaitVisualCommit(webView)
            withContext(Dispatchers.Main) {
                bitmap.eraseColor(backgroundColor)
                webView.draw(canvas)
            }
            if (hasNonUniformPixels(bitmap, backgroundColor)) {
                return bitmap
            }
            if (attempt < 3) {
                delay(75L)
            }
        }
        return bitmap
    }

    private suspend fun awaitVisualCommit(webView: WebView) {
        val commitDeferred = CompletableDeferred<Unit>()
        val reqId = visualCommitSeq.incrementAndGet()
        withContext(Dispatchers.Main) {
            webView.postVisualStateCallback(
                reqId,
                object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) {
                        commitDeferred.complete(Unit)
                    }
                }
            )
            webView.invalidate()
        }
        withTimeoutOrNull(VISUAL_COMMIT_TIMEOUT_MS) {
            commitDeferred.await()
        }
    }

    private fun hasNonUniformPixels(bitmap: Bitmap, backgroundColor: Int): Boolean {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return false
        val stepX = maxOf(1, w / 32)
        val stepY = maxOf(1, h / 32)
        var y = 0
        while (y < h) {
            var x = 0
            while (x < w) {
                if (bitmap.getPixel(x, y) != backgroundColor) {
                    return true
                }
                x += stepX
            }
            y += stepY
        }
        return false
    }

    private fun parseCssColor(hex: String, fallback: Int): Int {
        val cleaned = hex.trim().removePrefix("#")
        return runCatching {
            when (cleaned.length) {
                6 -> (0xFF000000L or cleaned.toLong(16)).toInt()
                8 -> {
                    val rgba = cleaned.toLong(16)
                    val r = ((rgba ushr 24) and 0xFF).toInt()
                    val g = ((rgba ushr 16) and 0xFF).toInt()
                    val b = ((rgba ushr 8) and 0xFF).toInt()
                    val a = (rgba and 0xFF).toInt()
                    AndroidColor.argb(a, r, g, b)
                }
                else -> fallback
            }
        }.getOrDefault(fallback)
    }

    private fun blockedResponse(): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "utf-8",
        403,
        "Blocked",
        emptyMap(),
        ByteArrayInputStream(ByteArray(0))
    )

    private class SandboxJsBridge(
        private val ready: CompletableDeferred<Unit>
    ) {
        @JavascriptInterface
        fun onReady() {
            ready.complete(Unit)
        }

        @JavascriptInterface
        fun onBlockRendered(
            requestId: String,
            width: Int,
            height: Int,
            errorMessage: String
        ) {
            pendingRenders[requestId]?.complete(
                BlockRenderOutcome(
                    width = width,
                    height = height,
                    errorMessage = errorMessage
                )
            )
        }
    }
}

private fun RichMediaThemeSnapshot.toJsonObject(): JSONObject = JSONObject().apply {
    put("isDark", isDark)
    put("isEditorial", isEditorial)
    put("canvas", canvasHex)
    put("card", cardHex)
    put("textPrimary", textPrimaryHex)
    put("textSecondary", textSecondaryHex)
    put("border", borderHex)
    put("accent", accentHex)
    put("bodySize", bodySize.toDouble())
    put("bodyLineHeight", bodyLineHeight.toDouble())
    put("captionSize", captionSize.toDouble())
}
