package com.biliscript.android.ui

internal fun displayModelName(model: String): String {
    val id = model.trim()
    return id.substringAfterLast('/').ifBlank { id }
}
