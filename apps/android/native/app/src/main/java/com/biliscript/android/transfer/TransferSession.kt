package com.biliscript.android.transfer

import android.os.SystemClock
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

private const val LIFETIME_MS = 600_000L
private const val PREFIX = "BS2:"
private const val QR_V40_M_BYTES = 2331
private const val BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
private const val CODE_LENGTH = 12
private const val INVALID_QR = "迁移二维码无效或接收码不匹配，请核对指纹后重新扫码。"
private const val EXPIRED = "接收会话已失效，请生成新接收码。"
private const val KDF_SALT = "BiliScript:credentials:v2:kdf"
private const val KDF_ITERATIONS = 600_000
private const val FINGERPRINT_LABEL = "BiliScript:credentials:v2:fingerprint"
private const val QR_AAD = "BiliScript:credentials:v2:qr"
private const val NONCE_BYTES = 12
private const val GCM_TAG_BITS = 128

internal class TransferSession(
    private val now: () -> Long = System::currentTimeMillis,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    initialCode: String? = null
) {
    val expiresAtMillis = (now() + LIFETIME_MS) / 1000 * 1000
    private val deadline = elapsed() + LIFETIME_MS
    val code: String
    val fingerprint: String
    private var key: SecretKey?
    private var closed = false

    init {
        require(initialCode == null || initialCode.length == CODE_LENGTH && initialCode.all { it in BASE32 })
        code = initialCode ?: generateCode()
        val keyBytes = deriveKey(code)
        fingerprint = fingerprintOf(keyBytes)
        key = SecretKeySpec(keyBytes, "AES")
        keyBytes.fill(0)
    }

    @Synchronized
    fun isActive(): Boolean {
        if (now() >= expiresAtMillis || elapsed() >= deadline) close()
        return !closed
    }

    @Synchronized
    fun open(qr: String): String {
        check(isActive()) { EXPIRED }
        val secret = checkNotNull(key) { "已接收过此会话的二维码，请生成新接收码。" }
        require(qr.startsWith(PREFIX) && qr.length <= QR_V40_M_BYTES) { INVALID_QR }
        val json = try {
            val encoded = qr.substring(PREFIX.length)
            val data = Base64.getUrlDecoder().decode(encoded)
            require(Base64.getUrlEncoder().withoutPadding().encodeToString(data) == encoded)
            require(data.size >= NONCE_BYTES + GCM_TAG_BITS / 8)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(GCM_TAG_BITS, data, 0, NONCE_BYTES))
            cipher.updateAAD(QR_AAD.toByteArray())
            val plaintext = cipher.doFinal(data, NONCE_BYTES, data.size - NONCE_BYTES)
            try {
                plaintext.decodeToString(throwOnInvalidSequence = true)
            } finally {
                plaintext.fill(0)
            }
        } catch (_: Exception) {
            throw IllegalArgumentException(INVALID_QR)
        }
        check(isActive()) { EXPIRED }
        key = null
        return json
    }

    @Synchronized
    fun close() {
        key = null
        closed = true
    }
}

private fun generateCode(): String {
    val random = SecureRandom()
    return buildString(CODE_LENGTH) {
        repeat(CODE_LENGTH) { append(BASE32[random.nextInt(BASE32.length)]) }
    }
}

private fun deriveKey(code: String): ByteArray {
    val spec = PBEKeySpec(code.toCharArray(), KDF_SALT.toByteArray(), KDF_ITERATIONS, 128)
    return try {
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
    } finally {
        spec.clearPassword()
    }
}

private fun fingerprintOf(key: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256")
    digest.update(FINGERPRINT_LABEL.toByteArray())
    digest.update(key)
    return digest.digest().take(6).chunked(2).joinToString("-") { "%02X%02X".format(it[0], it[1]) }
}
