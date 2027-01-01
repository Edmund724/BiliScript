package com.biliscript.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private const val BLOCK_SIZE = 64
private const val GROUP_SIZE = 16

@Serializable
private class QueryTerm(val key: String, val shard: Int, val factor: Double) {
    fun page(group: Int) = "P:$group:$shard"
}

@Serializable
private class ScoringRequest(
    val average: Double,
    val threshold: Double,
    val terms: List<QueryTerm>,
    val plans: List<IntArray>,
    val tieBlocks: Set<Int>
)

private fun ByteBuffer.unsigned(): Long {
    var value = 0L
    for (shift in 0..49 step 7) {
        val byte = get().toInt() and 255
        value = value or ((byte and 127).toLong() shl shift)
        if (byte < 128) {
            require((shift == 0 || byte > 0) && value <= 9_007_199_254_740_991L)
            return value
        }
    }
    error("索引整数超出安全范围")
}

private fun ByteBuffer.frequency(): Double {
    val integer = unsigned()
    if (integer != 0L) return integer.toDouble()
    val number = double
    require(number.isFinite() && number > 0 && number % 1.0 != 0.0)
    return number
}

private fun ByteBuffer.readLengths(lengths: DoubleArray) {
    require(limit() in 8..BLOCK_SIZE * 8 && limit() % 8 == 0)
    val count = limit() / 8
    for (i in 0 until count) {
        val length = double
        require(length == 0.0 || (length.isFinite() && length >= 1))
        lengths[i] = length
    }
    require(lengths[count - 1] > 0)
    lengths.fill(0.0, count)
}

private fun ByteBuffer.accumulate(term: QueryTerm, average: Double, lengths: DoubleArray, scores: DoubleArray) {
    val words = HashSet<String>()
    val domain = term.key.startsWith("host:")
    while (hasRemaining()) {
        val units = unsigned()
        require(units <= remaining() / 2)
        val key = if (units == 0L) "bg:" + char + char else CharArray(units.toInt()) { char }.concatToString()
        require(words.add(key))
        val matches = key == term.key
        val count = unsigned()
        require(count in 1L..BLOCK_SIZE.toLong())
        var offset = -1
        repeat(count.toInt()) {
            val entry = (get().toInt() and 255) - 1
            require(entry >= 0)
            offset += (entry and 63) + 1
            require(offset < BLOCK_SIZE)
            val tf = when (entry ushr 6) {
                0 -> frequency()
                1 -> 1.0
                2 -> 0.45
                else -> 0.9
            }
            if (matches) {
                val length = lengths[offset]
                require(length > 0)
                // 与共享 BM25 保持相同的浮点运算顺序，避免把同分的块排除在外。
                scores[offset] += if (domain) 1.0 else
                    term.factor * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (length / average)))
            }
        }
    }
    require(term.key in words)
}

private class PackedPages(private val bytes: ByteArray) {
    private val starts = IntArray(GROUP_SIZE)
    private val count: Int

    init {
        var slots = 1
        for (i in bytes.indices) {
            if (bytes[i] != '\n'.code.toByte()) continue
            require(slots < GROUP_SIZE)
            starts[slots++] = i + 1
        }
        require(starts[slots - 1] < bytes.size)
        count = slots
    }

    fun page(slot: Int): ByteBuffer {
        require(slot in 0 until count)
        val start = starts[slot]
        val end = if (slot + 1 == count) bytes.size else starts[slot + 1] - 1
        val size = end - start
        require(size > 0 && size % 4 == 0)
        // Java 的解码器接受尾部非零填充位，需与共享解码器的格式校验对齐。
        if (bytes[end - 1] == '='.code.toByte()) {
            if (bytes[end - 2] == '='.code.toByte()) require(bytes[end - 3].toInt().toChar() in "AQgw")
            else require(bytes[end - 2].toInt().toChar() in "AEIMQUYcgkosw048")
        }
        return Base64.getDecoder().decode(ByteBuffer.wrap(bytes, start, size)).order(ByteOrder.LITTLE_ENDIAN)
    }
}

internal fun scoreGeneralBlocks(
    request: String,
    read: (Collection<String>, (String, ByteArray) -> Unit) -> Unit
): String {
    val query = Json.decodeFromString<ScoringRequest>(request)
    require(query.average.isFinite() && query.average >= 1 && query.threshold.isFinite())
    require(query.terms.all { it.factor.isFinite() && it.factor >= 0 })
    val keys = HashSet<String>()
    for (plan in query.plans) {
        require(plan.size > 1 && plan[0] >= 0)
        val group = plan[0] / GROUP_SIZE
        keys.add("L:$group")
        for (i in 1 until plan.size) keys.add(query.terms[plan[i]].page(group))
    }
    val pages = HashMap<String, PackedPages>()
    read(keys) { key, bytes -> pages[key] = PackedPages(bytes) }
    val lengths = DoubleArray(BLOCK_SIZE)
    val scores = DoubleArray(BLOCK_SIZE)
    val survivors = ArrayList<Int>()
    for (plan in query.plans) {
        val block = plan[0]
        val group = block / GROUP_SIZE
        val slot = block % GROUP_SIZE
        pages.getValue("L:$group").page(slot).readLengths(lengths)
        scores.fill(0.0)
        for (i in 1 until plan.size) {
            val term = query.terms[plan[i]]
            pages.getValue(term.page(group)).page(slot).accumulate(term, query.average, lengths, scores)
        }
        val best = scores.max()
        if (best > query.threshold || (best == query.threshold && block in query.tieBlocks)) survivors.add(block)
    }
    return survivors.joinToString(",", "[", "]")
}
