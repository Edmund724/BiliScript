package com.biliscript.android.ui.theme

import android.hardware.input.InputManager
import android.view.InputDevice
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext

@Composable
internal fun rememberMouseConnected(): Boolean {
    val manager = LocalContext.current.getSystemService(InputManager::class.java)
    var connected by remember(manager) { mutableStateOf(false) }
    DisposableEffect(manager) {
        fun refresh() {
            connected = manager?.inputDeviceIds?.any { id ->
                val device = manager.getInputDevice(id)
                device != null && device.isExternal && !device.isVirtual && device.supportsSource(InputDevice.SOURCE_MOUSE)
            } == true
        }
        val listener = object : InputManager.InputDeviceListener {
            override fun onInputDeviceAdded(deviceId: Int) = refresh()
            override fun onInputDeviceRemoved(deviceId: Int) = refresh()
            override fun onInputDeviceChanged(deviceId: Int) = refresh()
        }
        manager?.registerInputDeviceListener(listener, null)
        refresh()
        onDispose { manager?.unregisterInputDeviceListener(listener) }
    }
    return connected
}
