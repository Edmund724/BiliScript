package com.biliscript.mobile.chat

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned

internal class ChatSelection {
    var id by mutableStateOf<String?>(null)
        private set
    private var bounds: Rect? = null
    private var root: LayoutCoordinates? = null

    fun enter(messageId: String) {
        id = messageId
        bounds = null
    }

    fun exit() {
        id = null
        bounds = null
        root = null
    }

    fun exit(messageId: String) {
        if (id == messageId) exit()
    }

    fun update(messageId: String, body: Rect?) {
        if (id == messageId) bounds = body
    }

    fun dismissOnOutsideTap(): Modifier {
        val selected = id ?: return Modifier
        return Modifier
            .onGloballyPositioned { root = it }
            .pointerInput(this, selected) {
                // 只观察触摸，不消费滚动、选择手柄和正文中的点击。
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val slop = viewConfiguration.touchSlop
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        if ((change.position - down.position).getDistanceSquared() > slop * slop) break
                        if (change.pressed) continue
                        val rect = bounds
                        val coordinates = root
                        val inside = rect != null && coordinates != null && coordinates.isAttached &&
                            rect.contains(coordinates.localToWindow(change.position))
                        if (!inside) exit(selected)
                        break
                    }
                }
            }
    }
}
