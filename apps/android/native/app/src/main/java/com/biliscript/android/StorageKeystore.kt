package com.biliscript.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class StorageKeystore(private val alias: String) {
    private val key by lazy {
        synchronized(StorageKeystore::class.java) {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            store.getKey(alias, null) as? SecretKey ?: createKey()
        }
    }

    private fun createKey(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        generator.init(
            KeyGenParameterSpec.Builder(alias, purposes)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    fun encrypt(name: String, value: String): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(name.toByteArray())
        check(cipher.iv.size == IV_BYTES)
        return cipher.iv + cipher.doFinal(value.toByteArray())
    }

    fun decrypt(name: String, bytes: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, IV_BYTES))
        cipher.updateAAD(name.toByteArray())
        return cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES).decodeToString()
    }

    private companion object {
        const val IV_BYTES = 12
    }
}

internal fun cleanCredential(value: String) = value.filterNot(Char::isISOControl)

private val credentialField = Regex(
    "(?:keys?|tokens?|cookies?|credentials?|secrets?|password|authorization|session|sessdata|bili[_-]?jct|bili[_-]?ticket|buvid[34])$",
    RegexOption.IGNORE_CASE
)

private fun sanitize(value: Any, sensitive: Boolean): Any = when (value) {
    is JSONObject -> value.apply {
        keys().forEach { name ->
            put(name, sanitize(get(name), sensitive || credentialField.containsMatchIn(name)))
        }
    }
    is JSONArray -> value.apply {
        for (index in 0 until length()) put(index, sanitize(get(index), sensitive))
    }
    is String -> if (sensitive) cleanCredential(value) else value
    else -> value
}

internal fun cleanLocalValue(name: String, json: String): String {
    val value = sanitize(JSONTokener(json).nextValue(), credentialField.containsMatchIn(name))
    return if (value is String) JSONObject.quote(value) else value.toString()
}
