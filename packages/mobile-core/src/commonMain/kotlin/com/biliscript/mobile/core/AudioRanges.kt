package com.biliscript.mobile.core

private const val MAX_BYTES = 512L * 1024 * 1024
private const val SEEK_THRESHOLD = 512L * 1024

// 宿主在同一把锁内写文件和发布区间。只有当前请求可以推进 cursor。
internal class AudioRanges {
    private val cached = mutableListOf<LongRange>()
    private var seekable = false
    private var end = MAX_BYTES
    private var start = 0L
    private var complete = false
    var size = -1L
        private set
    var cursor = 0L
        private set

    fun interrupt() {
        cursor = published
        complete = true
    }

    fun begin(offset: Long): LongRange {
        if (start < published) cached.add(start until published)
        start = offset
        cursor = offset
        complete = false
        val next = cached.filter { it.first > offset }.minOfOrNull { it.first }
        end = next ?: if (size > 0) size else MAX_BYTES
        return offset..(next?.minus(1) ?: Long.MAX_VALUE)
    }

    fun accept(status: Int, range: String?, length: Long?, encoding: String?) {
        require(encoding == null || encoding.equals("identity", ignoreCase = true))
        require(length == null || length in 1..MAX_BYTES)
        if (status == 200) {
            require(size < 0 && cursor == 0L && range == null)
            if (length != null) {
                size = length
                end = length
            }
            return
        }
        require(status == 206 && range != null)
        val total = range.substringAfterLast('/').toLong()
        require(total in 1..MAX_BYTES && (size < 0 || size == total))
        end = minOf(end, total)
        require(cursor < end && range.equals("bytes $cursor-${end - 1}/$total", ignoreCase = true))
        require(length == null || length == end - cursor)
        size = total
        seekable = true
    }

    // 留下响应的最后一个字节，确认 EOF 后再让解码器读到结尾。
    private val published get() = if (!complete && cursor == end) cursor - 1 else cursor

    fun needsRequest(offset: Long): Boolean = seekable &&
        (complete || offset < published || offset >= end || offset - cursor > SEEK_THRESHOLD)

    fun available(offset: Long): Long {
        if (offset >= start && offset < published) return published - offset
        val span = cached.firstOrNull { offset in it } ?: return 0
        return span.last + 1 - offset
    }

    inline fun append(count: Int, write: (Long) -> Unit) {
        require(count > 0 && count <= end - cursor)
        write(cursor)
        cursor += count
    }

    fun finish() {
        require(cursor > 0 && (size < 0 || cursor == end))
        if (size < 0) size = cursor
        complete = true
    }
}
