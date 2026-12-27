package com.biliscript.android.ui.settings

import java.net.URI

internal const val PRESET_ROUTE_PREFIX: String = "preset:"

internal fun providerHost(baseUrl: String): String =
    runCatching { URI(baseUrl).host }.getOrNull()?.takeIf { it.isNotBlank() } ?: baseUrl
