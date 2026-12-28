@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package com.biliscript.reader

import com.biliscript.mobile.me.AuthAccountState
import kotlinx.cinterop.*
import platform.CoreFoundation.*
import platform.Foundation.*
import platform.Security.*
import platform.posix.memcpy

// 模型钥匙串与分享扩展共用。B 站凭据只能使用主应用自己的访问组，缺少配置时拒绝回退。
internal object AppleBiliVault {
    private fun accountGroup(): String {
        val app = NSBundle.mainBundle
        val group = app.objectForInfoDictionaryKey("BiliAccountGroup") as? String
        val identifier = checkNotNull(app.bundleIdentifier)
        check(app.objectForInfoDictionaryKey("NSExtension") == null && group != null &&
            group.endsWith(".$identifier") && group != app.objectForInfoDictionaryKey("ModelGroup"))
        return group
    }

    private inline fun <T> dictionary(block: (CFMutableDictionaryRef) -> T): T {
        val values = checkNotNull(CFDictionaryCreateMutable(
            null, 0, kCFTypeDictionaryKeyCallBacks.ptr, kCFTypeDictionaryValueCallBacks.ptr
        ))
        try {
            return block(values)
        } finally {
            CFRelease(values)
        }
    }

    private fun put(target: CFMutableDictionaryRef, field: CFStringRef?, value: Any) {
        val retained = checkNotNull(CFBridgingRetain(value))
        try {
            CFDictionarySetValue(target, field, retained)
        } finally {
            CFRelease(retained)
        }
    }

    private inline fun <T> query(block: (CFMutableDictionaryRef) -> T): T = dictionary { keys ->
        CFDictionarySetValue(keys, kSecClass, kSecClassGenericPassword)
        put(keys, kSecAttrAccessGroup, accountGroup())
        put(keys, kSecAttrService, "BiliScript.BiliAccount")
        put(keys, kSecAttrAccount, "reader")
        block(keys)
    }

    fun load(): Pair<BiliCredentials, AuthAccountState.Authenticated>? = query { keys ->
        CFDictionarySetValue(keys, kSecReturnData, kCFBooleanTrue)
        memScoped {
            val output = alloc<CFTypeRefVar>()
            val status = SecItemCopyMatching(keys, output.ptr)
            if (status == errSecItemNotFound) return@memScoped null
            check(status == errSecSuccess)
            val data = CFBridgingRelease(output.value) as NSData
            check(data.length in 1uL..65536uL)
            val bytes = ByteArray(data.length.toInt())
            bytes.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
            try {
                checkNotNull(BiliCredentials.decode(bytes))
            } finally {
                bytes.fill(0)
            }
        }
    }

    fun save(credentials: BiliCredentials, profile: AuthAccountState.Authenticated) {
        val bytes = credentials.encode(profile)
        try {
            val data = bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
            fun attributes(target: CFMutableDictionaryRef) {
                CFDictionarySetValue(target, kSecAttrAccessible, kSecAttrAccessibleWhenUnlockedThisDeviceOnly)
                put(target, kSecValueData, data)
            }
            query { keys ->
                val status = dictionary { changes ->
                    attributes(changes)
                    SecItemUpdate(keys, changes)
                }
                if (status == errSecItemNotFound) {
                    attributes(keys)
                    check(SecItemAdd(keys, null) == errSecSuccess)
                } else check(status == errSecSuccess)
            }
        } finally {
            bytes.fill(0)
        }
    }

    fun clear() = query { keys ->
        val status = SecItemDelete(keys)
        check(status == errSecSuccess || status == errSecItemNotFound)
    }
}
