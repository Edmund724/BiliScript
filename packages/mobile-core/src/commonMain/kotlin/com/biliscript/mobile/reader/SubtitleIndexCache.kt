package com.biliscript.mobile.reader

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

internal class SubtitleIndexCache : AutoCloseable {
    private class Entry(val key: String, val value: String)

    private val entries = MutableStateFlow<List<Entry>?>(emptyList())

    fun read(key: String): String? = entries.value?.firstOrNull { it.key == key }?.value

    fun write(key: String, value: String) {
        if (key.length.toLong() + value.length > MAX_ENTRY_CHARS) return
        val entry = Entry(key, value)
        entries.update { current ->
            current?.let { listOfNotNull(entry, it.firstOrNull { old -> old.key != key }) }
        }
    }

    override fun close() {
        entries.value = null
    }

    private companion object {
        const val MAX_ENTRY_CHARS = 2 * 1024 * 1024
    }
}
