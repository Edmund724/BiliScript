package com.biliscript.reader

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asSkiaBitmap
import androidx.compose.ui.platform.LocalDensity
import com.biliscript.mobile.richmedia.RichMediaBlockSpec
import com.biliscript.mobile.richmedia.RichMediaKind
import com.biliscript.mobile.richmedia.RichMediaRenderState
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val captures = Mutex()

internal class AppleSnapshotCache(
    private val budget: Long,
    private val capture: suspend (RichMediaBlockSpec, Int, Double, RichMediaThemeSnapshot) -> ImageBitmap?
) {
    private data class Key(
        val spec: RichMediaBlockSpec,
        val width: Int,
        val density: Float,
        val fontScale: Float,
        val theme: RichMediaThemeSnapshot
    )
    private class Entry(val bitmap: ImageBitmap, val bytes: Long)

    private val entries = linkedMapOf<Key, Entry>()
    private var bytes = 0L
    private var generation = 0L

    fun clear() {
        generation++
        entries.clear()
        bytes = 0L
    }

    private fun recent(key: Key): ImageBitmap? {
        val entry = entries.remove(key) ?: return null
        entries[key] = entry
        return entry.bitmap
    }

    private fun put(key: Key, bitmap: ImageBitmap) {
        val cost = bitmap.asSkiaBitmap().rowBytes.toLong() * bitmap.height + key.spec.source.length * 2L
        if (cost > budget) return
        while (bytes + cost > budget || entries.size >= 32) {
            val oldest = entries.entries.first()
            bytes -= oldest.value.bytes
            entries.remove(oldest.key)
        }
        entries[key] = Entry(bitmap, cost)
        bytes += cost
    }

    @Composable
    fun snapshot(spec: RichMediaBlockSpec, width: Int, theme: RichMediaThemeSnapshot): RichMediaRenderState {
        if (!spec.closed || spec.kind == RichMediaKind.MATH || spec.source.isBlank()) return RichMediaRenderState.Failed
        val density = LocalDensity.current
        val key = Key(spec, width, density.density, density.fontScale, theme)
        var state by remember(this, key) {
            mutableStateOf<RichMediaRenderState>(recent(key)?.let(RichMediaRenderState::Ready) ?: RichMediaRenderState.Loading)
        }
        LaunchedEffect(this, key) {
            if (state is RichMediaRenderState.Ready) return@LaunchedEffect
            val start = generation
            val bitmap = try {
                captures.withLock {
                    recent(key) ?: capture(spec, width, key.density.toDouble(), theme)?.also {
                        currentCoroutineContext().ensureActive()
                        // 内存警告前已经发起的捕获仍可显示，但不回填已清空的缓存。
                        if (generation == start) put(key, it)
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            state = bitmap?.let(RichMediaRenderState::Ready) ?: RichMediaRenderState.Failed
        }
        return state
    }
}
