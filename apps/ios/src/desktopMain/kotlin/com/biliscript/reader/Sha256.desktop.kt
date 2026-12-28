package com.biliscript.reader

import java.security.MessageDigest

internal actual fun ByteArray.appleSha256(): ByteArray = MessageDigest.getInstance("SHA-256").digest(this)
