package com.biliscript.harmony

import androidx.compose.ui.res.internal.OhosAssetReader

internal actual suspend fun readResourceBytes(path: String): ByteArray = OhosAssetReader.read(path)
