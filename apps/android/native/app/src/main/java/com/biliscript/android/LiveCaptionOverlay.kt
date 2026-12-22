package com.biliscript.android

import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import com.biliscript.android.model.ReaderFontScale
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.theme.BiliScriptRadius
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTouchMin
import com.biliscript.android.ui.theme.BiliScriptTypography
import com.biliscript.android.ui.theme.resolveBiliScriptColors
import kotlin.math.abs
import kotlin.math.roundToInt

internal class LiveCaptionOverlay(
    context: Context,
    private val provider: String,
    private val onPause: (Boolean) -> Unit,
    private val onStop: () -> Unit,
    private val onRetry: () -> Unit,
    private val onSettings: () -> Unit
) {
    private val app = context.applicationContext
    private val window = if (Build.VERSION.SDK_INT >= 30) {
        val display = requireNotNull(app.getSystemService(DisplayManager::class.java)).getDisplay(Display.DEFAULT_DISPLAY)
        app.createDisplayContext(requireNotNull(display)).createWindowContext(LayoutParams.TYPE_APPLICATION_OVERLAY, null)
    } else app
    private val manager = requireNotNull(window.getSystemService(WindowManager::class.java))
    private val prefs = UiBootstrapPrefs(app).read()
    private val palette = ReaderPalette.fromWire(prefs.readerPalette)
    private val type = BiliScriptTypography(palette, ReaderFontScale.DEFAULT).material
    private val sizes = listOf(type.bodyLarge, type.headlineSmall, type.headlineLarge)
    private var sizeIndex = 1
    private var solid = false
    private var paused = false
    private var reviewing = false
    private var failure: String? = null
    private var message = "正在连接"
    private var draft = ""
    private val history = ArrayDeque<Entry>()
    private val handler = Handler(Looper.getMainLooper())
    private val expiry = Runnable { expire() }
    private var visibleFinals = 0
    private val hideLive = Runnable {
        visibleFinals = 0
        draft = ""
        render()
    }

    private data class Entry(val text: String, val expiresAt: Long)

    private val params = LayoutParams(
        LayoutParams.TYPE_APPLICATION_OVERLAY,
        LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT
    ).apply { gravity = Gravity.TOP or Gravity.LEFT }
    private var showing = false
    private var horizontal = 0.5f
    private var vertical = 0.8f
    private var maxX = 0
    private var maxY = 0
    private val panel = object : LinearLayout(window) {
        override fun onConfigurationChanged(newConfig: Configuration) {
            super.onConfigurationChanged(newConfig)
            if (showing) configure()
        }
    }.apply { orientation = LinearLayout.VERTICAL }

    private val title = TextView(window).apply {
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        gravity = Gravity.CENTER_VERTICAL
        textSize = type.labelMedium.fontSize.value
        setOnTouchListener(Drag())
    }
    private val pause = action("暂停") {
        paused = !paused
        message = if (paused) "已暂停" else "正在连接"
        reviewing = false
        history.clear()
        handler.removeCallbacks(expiry)
        handler.removeCallbacks(hideLive)
        visibleFinals = 0
        draft = ""
        updateControls()
        configure()
        onPause(paused)
    }
    private val font = action("字号") {
        sizeIndex = (sizeIndex + 1) % sizes.size
        configure()
    }
    private val backdrop = action("实底") {
        solid = !solid
        configure()
    }
    private val resume = action("返回实时字幕") {
        reviewing = false
        updateControls()
        configure()
    }
    private val retry = action("重试") {
        failure = null
        message = "正在连接"
        updateControls()
        configure()
        onRetry()
    }
    private val settings = action("设置", onSettings)
    private val stop = action("停止", onStop)
    private val toolbar = LinearLayout(window).apply {
        gravity = Gravity.CENTER_VERTICAL
        addView(title, LinearLayout.LayoutParams(0, LayoutParams.MATCH_PARENT, 1f))
        listOf(pause, font, backdrop, resume, retry, settings, stop).forEach {
            addView(it, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
        }
    }
    private val words = TextView(window).apply {
        includeFontPadding = false
        setLineSpacing(0f, 1.1f)
    }
    private val body = object : ScrollView(window) {
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            super.onLayout(changed, l, t, r, b)
            if (!reviewing && failure == null) scrollTo(0, words.height)
        }
    }.apply {
        addView(words)
        setOnClickListener {
            if (history.isEmpty() && draft.isEmpty()) return@setOnClickListener
            reviewing = true
            updateControls()
            configure()
            post { scrollTo(0, words.height) }
        }
    }

    init {
        title.addOnLayoutChangeListener { _, left, _, right, _, oldLeft, _, oldRight, _ ->
            if (right - left != oldRight - oldLeft) updateTitle()
        }
        panel.addView(toolbar)
        panel.addView(body)
    }

    fun show() {
        if (showing) return
        updateControls()
        configure()
        manager.addView(panel, params)
        showing = true
    }

    fun close() {
        handler.removeCallbacks(expiry)
        handler.removeCallbacks(hideLive)
        history.clear()
        visibleFinals = 0
        draft = ""
        words.text = ""
        if (!showing) return
        showing = false
        manager.removeViewImmediate(panel)
    }

    fun status(text: String) {
        message = text
        updateTitle()
    }

    fun error(text: String) {
        failure = text
        reviewing = false
        paused = false
        visibleFinals = 0
        draft = ""
        updateControls()
        configure()
        body.scrollTo(0, 0)
    }

    fun caption(text: String, final: Boolean) {
        if (paused || failure != null) return
        if (!final && draft == text) return
        draft = if (final) "" else text
        if (final && text.isNotBlank()) {
            visibleFinals = minOf(2, visibleFinals + 1)
            history.addLast(Entry(text, SystemClock.uptimeMillis() + HISTORY_MS))
            if (history.size == 1) scheduleExpiry()
        }
        handler.removeCallbacks(hideLive)
        handler.postDelayed(hideLive, LIVE_MS)
        render()
    }

    fun clearDraft() {
        if (draft.isEmpty()) return
        draft = ""
        render()
    }

    private fun scheduleExpiry() {
        history.firstOrNull()?.let { handler.postAtTime(expiry, it.expiresAt) }
    }

    private fun expire() {
        val now = SystemClock.uptimeMillis()
        while (history.isNotEmpty() && history.first().expiresAt <= now) history.removeFirst()
        scheduleExpiry()
        render()
    }

    private fun render() {
        val latest = when {
            failure != null -> failure.orEmpty()
            reviewing -> (history.map { it.text } + draft).filter { it.isNotEmpty() }.joinToString("\n")
                .ifEmpty { "最近 30 秒暂无字幕" }
            paused -> "点按「继续」恢复识别"
            visibleFinals == 0 -> draft
            else -> {
                val count = if (draft.isEmpty()) 2 else 1
                (history.takeLast(minOf(visibleFinals, count)).map { it.text } + draft)
                    .filter { it.isNotEmpty() }.joinToString("\n")
            }
        }.ifEmpty { if (history.isEmpty()) "等待语音" else "点按回看最近 30 秒" }
        if (words.text.toString() != latest) words.text = latest
    }

    private fun updateTitle() {
        val state = when {
            failure != null -> "识别出错"
            paused -> "已暂停"
            reviewing -> "最近 30 秒"
            else -> message.ifEmpty { "识别中" }
        }
        val name = if (title.width > 0) {
            TextUtils.ellipsize(provider, title.paint, title.width.toFloat(), TextUtils.TruncateAt.END)
        } else provider
        val label = "$name\n$state"
        if (title.text.toString() != label) title.text = label
    }

    private fun updateControls() {
        updateTitle()
        val failed = failure != null
        pause.text = if (paused) "继续" else "暂停"
        pause.visibility = if (failed) View.GONE else View.VISIBLE
        retry.visibility = if (failed) View.VISIBLE else View.GONE
        settings.visibility = retry.visibility
        resume.visibility = if (reviewing) View.VISIBLE else View.GONE
        font.visibility = if (failed || reviewing) View.GONE else View.VISIBLE
        backdrop.visibility = font.visibility
        body.isClickable = !reviewing && !failed
        body.setOnTouchListener(if (body.isClickable) Drag() else null)
        body.isVerticalScrollBarEnabled = !body.isClickable
        body.contentDescription = if (body.isClickable) "回看最近 30 秒字幕" else null
    }

    private fun action(label: String, click: () -> Unit) = TextView(window).apply {
        gravity = Gravity.CENTER
        text = label
        textSize = type.labelLarge.fontSize.value
        minimumWidth = px(BiliScriptTouchMin)
        minimumHeight = px(BiliScriptTouchMin)
        val padding = px(BiliScriptSpacing.detail)
        setPadding(padding, 0, padding, 0)
        filterTouchesWhenObscured = true
        setOnClickListener { click() }
    }

    private fun px(value: Dp) = (window.resources.displayMetrics.density * value.value).roundToInt()

    private fun configure() {
        val config = window.resources.configuration
        val dark = when (ReaderThemeMode.fromWire(prefs.readerTheme)) {
            ReaderThemeMode.DARK -> true
            ReaderThemeMode.LIGHT -> false
            ReaderThemeMode.SYSTEM -> (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        }
        val colors = resolveBiliScriptColors(dark, palette)
        panel.background = GradientDrawable().apply {
            cornerRadius = px(BiliScriptRadius.lg).toFloat()
            setColor(colors.card.copy(alpha = if (solid) 1f else 0.86f).toArgb())
        }
        val side = px(BiliScriptSpacing.item)
        val gap = px(BiliScriptSpacing.related)
        panel.setPadding(side, 0, side, gap)
        title.setTextColor(colors.textPrimary.toArgb())
        listOf(pause, font, backdrop, resume, retry, settings).forEach { it.setTextColor(colors.textPrimary.toArgb()) }
        stop.setTextColor(colors.danger.toArgb())
        words.setTextColor(colors.textPrimary.toArgb())
        words.gravity = if (reviewing || failure != null) Gravity.START else Gravity.CENTER
        words.textSize = if (failure != null) type.bodyLarge.fontSize.value else sizes[sizeIndex].fontSize.value
        font.contentDescription = "字幕字号" + listOf("小", "中", "大")[sizeIndex]
        backdrop.text = if (solid) "半透" else "实底"

        val density = window.resources.displayMetrics.density
        var width = (config.screenWidthDp * density).roundToInt()
        var height = (config.screenHeightDp * density).roundToInt()
        if (Build.VERSION.SDK_INT >= 30) {
            val metrics = manager.currentWindowMetrics
            val safe = metrics.windowInsets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            width = metrics.bounds.width() - safe.left - safe.right
            height = metrics.bounds.height() - safe.top - safe.bottom
        }
        params.width = minOf(width - 2 * gap, (density * 640).roundToInt())
        val lines = when {
            reviewing -> 7
            failure != null -> 4
            else -> 2
        }
        val bodyHeight = minOf(words.lineHeight * lines, height / 2).coerceAtLeast(px(BiliScriptTouchMin))
        words.minimumHeight = bodyHeight
        body.layoutParams = LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, bodyHeight)
        render()
        panel.measure(
            View.MeasureSpec.makeMeasureSpec(params.width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST)
        )
        params.height = panel.measuredHeight
        maxX = (width - params.width).coerceAtLeast(0)
        maxY = (height - params.height).coerceAtLeast(0)
        params.x = (horizontal * maxX).roundToInt()
        params.y = (vertical * maxY).roundToInt()
        if (showing) manager.updateViewLayout(panel, params)
    }

    private inner class Drag : View.OnTouchListener {
        private val slop = ViewConfiguration.get(window).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var startX = 0
        private var startY = 0
        private var dragging = false
        private var scheduled = false
        private val move = Runnable {
            scheduled = false
            if (showing) manager.updateViewLayout(panel, params)
        }

        override fun onTouch(view: View, event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downX).roundToInt()
                    val dy = (event.rawY - downY).roundToInt()
                    if (!dragging && abs(dx) <= slop && abs(dy) <= slop) return true
                    dragging = true
                    params.x = (startX + dx).coerceIn(0, maxX)
                    params.y = (startY + dy).coerceIn(0, maxY)
                    if (maxX > 0) horizontal = params.x.toFloat() / maxX
                    if (maxY > 0) vertical = params.y.toFloat() / maxY
                    if (!scheduled) {
                        scheduled = true
                        panel.postOnAnimation(move)
                    }
                }
                MotionEvent.ACTION_UP -> if (!dragging && view.isClickable) view.performClick()
            }
            return true
        }
    }

    private companion object {
        const val LIVE_MS = 5_000L
        const val HISTORY_MS = 30_000L
    }
}
