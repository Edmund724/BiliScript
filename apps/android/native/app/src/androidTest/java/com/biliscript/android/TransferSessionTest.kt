package com.biliscript.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.biliscript.android.TransferTestSender.encodeQr
import com.biliscript.android.TransferTestSender.encrypt
import com.biliscript.android.TransferTestSender.scanWithPaddedRows
import com.biliscript.android.transfer.TransferSession
import com.biliscript.android.transfer.decodeTransferQr
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TransferSessionTest {
    @Test
    fun generatesTwelveCharacterCodeAndDerivedFingerprint() {
        val receiver = TransferSession()
        assertTrue(receiver.code.matches(Regex("[A-Z2-7]{12}")))
        assertTrue(receiver.fingerprint.matches(Regex("[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}")))
    }

    @Test
    fun opensQrSealedByExtension() {
        val receiver = TransferSession(initialCode = "ABCDEFGHJKLM")
        assertEquals("A658-E242-267F", receiver.fingerprint)
        assertEquals(
            """{"provider":"测试"}""",
            receiver.open("BS2:rxPDQPP_0xvbyK6P3p97xppWnsG_W_iIC3TOfZigyvb-NIks5srDWJZy8HA4kneYsQ")
        )
    }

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
        assertThrows(IllegalArgumentException::class.java) { receiver.open("BS1:" + qr.substring(4)) }
        assertEquals(json, receiver.open(scanWithPaddedRows(qr)))
        assertThrows(IllegalStateException::class.java) { receiver.open(qr) }
        assertTrue(receiver.isActive())
        receiver.close()
        assertFalse(receiver.isActive())
    }

    @Test
    fun readsFullCapacityQrWithMisleadingFinderPatterns() {
        val qr = encodeQr(ByteArray(1745).also { SecureRandom().nextBytes(it) })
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
    private const val KDF_SALT = "BiliScript:credentials:v2:kdf"
    private const val KDF_ITERATIONS = 600_000
    private const val QR_AAD = "BiliScript:credentials:v2:qr"
    private const val NONCE_BYTES = 12
    private const val GCM_TAG_BITS = 128

    fun scan(code: String, json: String) = scanWithPaddedRows(encodeQr(encrypt(code, json)))

    fun encrypt(code: String, json: String): ByteArray {
        val spec = PBEKeySpec(code.toCharArray(), KDF_SALT.toByteArray(), KDF_ITERATIONS, 128)
        val key = try {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        } finally {
            spec.clearPassword()
        }
        val nonce = ByteArray(NONCE_BYTES).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, nonce))
        cipher.updateAAD(QR_AAD.toByteArray())
        return nonce + cipher.doFinal(json.encodeToByteArray())
    }

    fun encodeQr(ciphertext: ByteArray) =
        "BS2:" + Base64.getUrlEncoder().withoutPadding().encodeToString(ciphertext)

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
