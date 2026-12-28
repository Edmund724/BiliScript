@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import kotlinx.cinterop.*
import platform.CoreCrypto.CC_SHA256

internal actual fun ByteArray.appleSha256(): ByteArray {
    val digest = ByteArray(32)
    usePinned { input ->
        digest.usePinned { out ->
            CC_SHA256(if (isEmpty()) null else input.addressOf(0), size.toUInt(), out.addressOf(0).reinterpret())
        }
    }
    return digest
}
