package com.biliscript.android.transfer

import android.os.SystemClock
import com.google.crypto.tink.HybridDecrypt
import com.google.crypto.tink.KeysetHandle
import com.google.crypto.tink.hybrid.HpkeParameters
import com.google.crypto.tink.hybrid.HpkePrivateKey
import com.google.crypto.tink.hybrid.HybridConfig2026
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64

private const val LIFETIME_MS = 600_000L
private const val PREFIX = "BS1:"
private const val QR_V40_M_BYTES = 2331
private const val BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
private const val INVALID_QR = "迁移二维码无效或接收码不匹配，请核对指纹后重新扫码。"
private const val EXPIRED = "接收会话已失效，请生成新接收码。"

internal class TransferSession(
    private val now: () -> Long = System::currentTimeMillis,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime
) {
    val expiresAtMillis = (now() + LIFETIME_MS) / 1000 * 1000
    private val deadline = elapsed() + LIFETIME_MS
    val code: String
    val fingerprint: String
    private val info: ByteArray
    private var decryptor: HybridDecrypt?
    private var closed = false

    init {
        val params = HpkeParameters.builder()
            .setKemId(HpkeParameters.KemId.DHKEM_X25519_HKDF_SHA256)
            .setKdfId(HpkeParameters.KdfId.HKDF_SHA256)
            .setAeadId(HpkeParameters.AeadId.AES_128_GCM)
            .setVariant(HpkeParameters.Variant.NO_PREFIX)
            .build()
        val config = HybridConfig2026.get()
        val keys = KeysetHandle.generateNew(params, config)
        decryptor = keys.getPrimitive(config, HybridDecrypt::class.java)
        val publicKey = (keys.primary.key as HpkePrivateKey).publicKey.publicKeyBytes.toByteArray()
        val bytes = ByteBuffer.allocate(37)
            .put(1)
            .putInt((expiresAtMillis / 1000).toInt())
            .put(publicKey)
            .array()
        val canonical = encodeBase32(bytes)
        code = canonical.chunked(5).joinToString("-")
        info = "BiliScript:credentials:v1:$canonical".encodeToByteArray()
        fingerprint = MessageDigest.getInstance("SHA-256").digest(info)
            .take(6).chunked(2).joinToString("-") { "%02X%02X".format(it[0], it[1]) }
    }

    @Synchronized
    fun isActive(): Boolean {
        if (now() >= expiresAtMillis || elapsed() >= deadline) close()
        return !closed
    }

    @Synchronized
    fun open(qr: String): String {
        check(isActive()) { EXPIRED }
        val key = checkNotNull(decryptor) { "已接收过此会话的二维码，请生成新接收码。" }
        require(qr.startsWith(PREFIX) && qr.length <= QR_V40_M_BYTES) { INVALID_QR }
        val json = try {
            val encoded = qr.substring(PREFIX.length)
            val ciphertext = Base64.getUrlDecoder().decode(encoded)
            require(Base64.getUrlEncoder().withoutPadding().encodeToString(ciphertext) == encoded)
            val plaintext = key.decrypt(ciphertext, info)
            try {
                plaintext.decodeToString(throwOnInvalidSequence = true)
            } finally {
                plaintext.fill(0)
            }
        } catch (_: Exception) {
            throw IllegalArgumentException(INVALID_QR)
        }
        check(isActive()) { EXPIRED }
        decryptor = null
        return json
    }

    @Synchronized
    fun close() {
        decryptor = null
        closed = true
    }
}

private fun encodeBase32(bytes: ByteArray) = buildString {
    var buffer = 0
    var bits = 0
    for (byte in bytes) {
        buffer = (buffer shl 8) or (byte.toInt() and 255)
        bits += 8
        while (bits >= 5) {
            bits -= 5
            append(BASE32[(buffer ushr bits) and 31])
        }
    }
    if (bits != 0) append(BASE32[(buffer shl (5 - bits)) and 31])
}
