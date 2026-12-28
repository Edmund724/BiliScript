@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.reader

import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import platform.CoreCrypto.CCHmac
import platform.CoreCrypto.kCCHmacAlgSHA1
import platform.CoreCrypto.kCCHmacAlgSHA256
import platform.Foundation.NSUserDefaults

internal const val ASR_LANGUAGE = "asrLanguage"

internal fun VideoEntry.recognitionSnapshot(
    service: ChatModel? = models(true).readModels()?.current, paidConfirmed: Boolean = false
) = RecognitionSnapshot(
    service, models(false).readModels()?.items.orEmpty(),
    NSUserDefaults.standardUserDefaults.stringForKey(ASR_LANGUAGE) ?: "auto",
    paidConfirmed
)

internal fun appleHmac(sha1: Boolean, key: ByteArray, message: ByteArray): ByteArray {
    require(key.isNotEmpty() && message.isNotEmpty())
    val output = ByteArray(if (sha1) 20 else 32)
    val algorithm = if (sha1) kCCHmacAlgSHA1 else kCCHmacAlgSHA256
    key.usePinned { secret ->
        message.usePinned { data ->
            output.usePinned { digest ->
                CCHmac(algorithm.convert(), secret.addressOf(0), key.size.convert(),
                    data.addressOf(0), message.size.convert(), digest.addressOf(0))
            }
        }
    }
    return output
}
