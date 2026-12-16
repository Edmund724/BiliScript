package com.biliscript.android

import android.app.KeyguardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.provider.Settings
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import android.widget.TextView
import androidx.compose.ui.graphics.toArgb
import com.biliscript.android.model.ReaderPalette
import com.biliscript.android.model.ReaderThemeMode
import com.biliscript.android.ui.theme.resolveBiliScriptColors
import kotlin.math.abs
import kotlin.math.roundToInt

internal class CompanionBall(
    context: Context,
    private val onOpen: () -> Unit,
    private val onClose: () -> Unit
) {
    private val app = context.applicationContext
    private val window = if (Build.VERSION.SDK_INT >= 30) {
        val display = requireNotNull(app.getSystemService(DisplayManager::class.java)).getDisplay(Display.DEFAULT_DISPLAY)
        app.createDisplayContext(requireNotNull(display)).createWindowContext(LayoutParams.TYPE_APPLICATION_OVERLAY, null)
    } else app
    private val manager = window.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val keyguard = app.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    private val touchSlop = ViewConfiguration.get(window).scaledTouchSlop
    private var onRight = true
    private var heightFraction = 0.6f
    private var visible = false
    private var dragging = false
    private var downX = 0f
    private var downY = 0f
    private var startX = 0
    private var startY = 0
    private var maxX = 0
    private var maxY = 0
    private val params = overlayParams().apply { gravity = Gravity.TOP or Gravity.LEFT }
    private val targetParams = overlayParams().apply {
        gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        flags = flags or LayoutParams.FLAG_NOT_TOUCHABLE
    }
    private val target = TextView(window).apply {
        text = "×"
        textSize = 28f
        gravity = Gravity.CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val button: ImageView = object : ImageView(window) {
        override fun onConfigurationChanged(newConfig: Configuration) {
            super.onConfigurationChanged(newConfig)
            if (!visible) return
            resetDrag()
            configure()
            move()
            removeCallbacks(fade)
            postDelayed(fade, IDLE_MS)
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (!visible) return false
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    removeCallbacks(fade)
                    animate().cancel()
                    alpha = 1f
                    downX = event.rawX
                    downY = event.rawY
                    startX = params.x
                    startY = params.y
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downX).roundToInt()
                    val dy = (event.rawY - downY).roundToInt()
                    if (!dragging) {
                        if (abs(dx) <= touchSlop && abs(dy) <= touchSlop) return true
                        if (!attach(target, targetParams)) {
                            hide()
                            return true
                        }
                        dragging = true
                    }
                    params.x = (startX + dx).coerceIn(0, maxX)
                    params.y = (startY + dy).coerceIn(0, maxY)
                    target.alpha = if (overTarget()) 1f else 0.65f
                    move()
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragging) {
                        postDelayed(fade, IDLE_MS)
                        return performClick()
                    }
                    if (overTarget()) {
                        hide()
                        onClose()
                        return true
                    }
                    onRight = params.x > maxX / 2
                    heightFraction = params.y.toFloat() / maxY.coerceAtLeast(1)
                    settle()
                }
                MotionEvent.ACTION_CANCEL -> settle()
            }
            return true
        }
    }.apply {
        setImageResource(R.drawable.ic_reader_task)
        contentDescription = "打开 BiliScript 伴读"
        filterTouchesWhenObscured = true
        setOnClickListener { if (!keyguard.isKeyguardLocked) onOpen() }
        setOnLongClickListener {
            hide()
            onClose()
            true
        }
        setAccessibilityDelegate(object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.addAction(AccessibilityNodeInfo.AccessibilityAction(
                    AccessibilityNodeInfo.ACTION_LONG_CLICK, "关闭伴读悬浮球"
                ))
            }
        })
    }
    private val fade = Runnable {
        button.animate().alpha(0.52f).setDuration(220L).start()
    }

    fun show() {
        if (visible || !Settings.canDrawOverlays(app) || keyguard.isKeyguardLocked) return
        configure()
        visible = attach(button, params)
        if (visible) button.postDelayed(fade, IDLE_MS)
    }

    fun hide() {
        if (!visible) return
        visible = false
        resetDrag()
        button.removeCallbacks(fade)
        button.animate().cancel()
        button.alpha = 1f
        manager.removeViewImmediate(button)
    }

    private fun configure() {
        val config = window.resources.configuration
        val density = window.resources.displayMetrics.density
        val size = (48 * density).roundToInt()
        val padding = size / 4
        params.width = size
        params.height = size
        targetParams.width = size
        targetParams.height = size
        targetParams.y = size / 2
        if (Build.VERSION.SDK_INT >= 30) {
            val metrics = manager.currentWindowMetrics
            val insets = metrics.windowInsets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            maxX = (metrics.bounds.width() - insets.left - insets.right - size).coerceAtLeast(0)
            maxY = (metrics.bounds.height() - insets.top - insets.bottom - size).coerceAtLeast(0)
        } else {
            maxX = ((config.screenWidthDp * density).roundToInt() - size).coerceAtLeast(0)
            maxY = ((config.screenHeightDp * density).roundToInt() - size).coerceAtLeast(0)
        }
        snap()
        val prefs = UiBootstrapPrefs(app).read()
        val dark = when (ReaderThemeMode.fromWire(prefs.readerTheme)) {
            ReaderThemeMode.DARK -> true
            ReaderThemeMode.LIGHT -> false
            ReaderThemeMode.SYSTEM -> (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        }
        val colors = resolveBiliScriptColors(dark, ReaderPalette.fromWire(prefs.readerPalette))
        button.setPadding(padding, padding, padding, padding)
        button.background = circle(colors.accent.toArgb())
        button.setColorFilter(colors.onAccent.toArgb())
        target.background = circle(colors.card.toArgb())
        target.setTextColor(colors.danger.toArgb())
    }

    private fun circle(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(color)
    }

    private fun overlayParams() = LayoutParams(
        LayoutParams.TYPE_APPLICATION_OVERLAY,
        LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL,
        PixelFormat.TRANSLUCENT
    )

    private fun attach(view: View, layout: LayoutParams): Boolean = try {
        manager.addView(view, layout)
        true
    } catch (_: WindowManager.BadTokenException) {
        false
    } catch (_: SecurityException) {
        false
    }

    private fun move() {
        if (visible) manager.updateViewLayout(button, params)
    }

    private fun overTarget() = abs(params.x - maxX / 2) <= params.width && params.y >= maxY - params.height * 2

    private fun resetDrag() {
        if (dragging) manager.removeViewImmediate(target)
        dragging = false
    }

    private fun settle() {
        resetDrag()
        snap()
        move()
        button.postDelayed(fade, IDLE_MS)
    }

    private fun snap() {
        params.x = if (onRight) maxX else 0
        params.y = (maxY * heightFraction).roundToInt()
    }

    private companion object {
        const val IDLE_MS = 3000L
    }
}
