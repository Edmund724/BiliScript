package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.TransferTestSender.encodeQr
import com.biliscript.android.TransferTestSender.encrypt
import com.biliscript.android.TransferTestSender.scanWithPaddedRows
import com.biliscript.android.transfer.TransferSession
import com.biliscript.android.transfer.decodeTransferQr
import com.google.crypto.tink.HybridEncrypt
import com.google.crypto.tink.KeysetHandle
import com.google.crypto.tink.hybrid.HpkeParameters
import com.google.crypto.tink.hybrid.HpkePublicKey
import com.google.crypto.tink.hybrid.HybridConfig2026
import com.google.crypto.tink.util.Bytes
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.math.BigInteger
import java.util.Base64
import java.util.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TransferSessionTest {
    @Test
    fun onlyMatchingUntamperedQrCanBeOpenedOnce() {
        val receiver = TransferSession()
        val json = """{"provider":"测试"}"""
        val ciphertext = encrypt(receiver.code, json)
        val qr = encodeQr(ciphertext)
        val corrupted = ciphertext.copyOf()
        corrupted[corrupted.lastIndex] = (corrupted.last().toInt() xor 1).toByte()

        assertThrows(IllegalArgumentException::class.java) { TransferSession().open(qr) }
        assertThrows(IllegalArgumentException::class.java) { receiver.open(encodeQr(corrupted)) }
        assertThrows(IllegalArgumentException::class.java) { receiver.open("$qr=") }
        assertEquals(json, receiver.open(scanWithPaddedRows(qr)))
        assertThrows(IllegalStateException::class.java) { receiver.open(qr) }
        assertTrue(receiver.isActive())
        receiver.close()
        assertFalse(receiver.isActive())
    }

    @Test
    fun readsFullCapacityQrWithMisleadingFinderPatterns() {
        val qr = encodeQr(ByteArray(1745).also { Random(2L).nextBytes(it) })
        assertEquals(qr, scanWithPaddedRows(qr, size = 740))
    }

    @Test
    fun cancelledSessionRejectsItsOwnQr() {
        val receiver = TransferSession()
        val qr = encodeQr(encrypt(receiver.code, "{}"))
        receiver.close()
        assertThrows(IllegalStateException::class.java) { receiver.open(qr) }
    }

    @Test
    fun monotonicDeadlineLimitsSessionEvenAfterClockRollback() {
        var wall = 1_800_000_000_000L
        var elapsed = 100L
        val receiver = TransferSession({ wall }, { elapsed })
        wall -= 60_000
        elapsed += 600_000
        assertFalse(receiver.isActive())
    }

    @Test
    fun expiredPreviewStaysExpiredAfterClockRollback() {
        var wall = 1_800_000_000_000L
        val receiver = TransferSession(now = { wall })
        receiver.open(encodeQr(encrypt(receiver.code, "{}")))
        wall = receiver.expiresAtMillis
        assertFalse(receiver.isActive())
        wall -= 1_000
        assertFalse(receiver.isActive())
    }

}

internal object TransferTestSender {
    fun scan(code: String, json: String) = scanWithPaddedRows(encodeQr(encrypt(code, json)))

    fun encrypt(code: String, json: String): ByteArray {
        val canonical = code.replace("-", "")
        val bits = canonical.fold(BigInteger.ZERO) { n, c ->
            n.shiftLeft(5) + BigInteger.valueOf("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toLong())
        }
        val bytes = bits.shiftRight(4).toByteArray()
        val params = HpkeParameters.builder()
            .setKemId(HpkeParameters.KemId.DHKEM_X25519_HKDF_SHA256)
            .setKdfId(HpkeParameters.KdfId.HKDF_SHA256)
            .setAeadId(HpkeParameters.AeadId.AES_128_GCM)
            .setVariant(HpkeParameters.Variant.NO_PREFIX)
            .build()
        val key = HpkePublicKey.create(params, Bytes.copyFrom(bytes.copyOfRange(5, 37)), null)
        val config = HybridConfig2026.get()
        val sender = KeysetHandle.newBuilder()
            .setConfiguration(config)
            .addEntry(KeysetHandle.importKey(key).withRandomId().makePrimary())
            .build()
            .getPrimitive(config, HybridEncrypt::class.java)
        return sender.encrypt(json.encodeToByteArray(), "BiliScript:credentials:v1:$canonical".encodeToByteArray())
    }

    fun encodeQr(ciphertext: ByteArray) =
        "BS1:" + Base64.getUrlEncoder().withoutPadding().encodeToString(ciphertext)

    fun scanWithPaddedRows(qr: String, size: Int = 512): String {
        val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M)
        val matrix = QRCodeWriter().encode(qr, BarcodeFormat.QR_CODE, size, size, hints)
        val stride = matrix.width + 16
        val luma = ByteArray(stride * matrix.height) { index ->
            val x = index % stride
            if (x < matrix.width && matrix[x, index / stride]) 0 else -1
        }
        return checkNotNull(decodeTransferQr(luma, stride, matrix.width, matrix.height))
    }
}
