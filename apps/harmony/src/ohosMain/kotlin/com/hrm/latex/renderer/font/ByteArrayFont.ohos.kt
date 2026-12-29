package com.hrm.latex.renderer.font

import androidx.compose.runtime.platformLockObject
import androidx.compose.runtime.synchronized
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.platform.Font as PlatformFont

// CPF 隐藏了 LoadedFont 的字节。记录一次性加载器创建的字体与度量字节的配对。
private val lock = platformLockObject()
private val fonts = mutableMapOf<Font, ByteArray>()

internal actual fun fontFromBytes(
    identity: String,
    bytes: ByteArray,
    weight: FontWeight,
    style: FontStyle
): Font = PlatformFont(identity, bytes, weight, style).also {
    synchronized(lock) { fonts[it] = bytes }
}

internal actual fun Font.matchesKatexResource(bytes: ByteArray): Boolean =
    synchronized(lock) { fonts[this] === bytes }
