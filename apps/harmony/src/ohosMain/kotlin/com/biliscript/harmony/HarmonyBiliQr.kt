package com.biliscript.harmony

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import com.biliscript.mobile.me.QrGenerateResult
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.jetbrains.skia.Color
import org.jetbrains.skia.Paint
import org.jetbrains.skia.Rect
import org.jetbrains.skia.Surface

private const val BILI_PASSPORT_QR_BASE = "https://passport.bilibili.com/x/passport-login/web/qrcode"
private const val BILI_PASSPORT_MAX_BYTES = 64 * 1024

// 独立的 Passport 二维码接口不携带本机任何账号凭据，也不跟随重定向。
internal suspend fun requestHarmonyLoginQr(
    loopbackOrigin: String? = null
): QrGenerateResult {
    val (payload, _) = fetchBiliPassport(code = null, loopbackOrigin = loopbackOrigin)
    return parseHarmonyLoginQr(payload)
}

internal suspend fun pollHarmonyLoginQr(
    code: QrGenerateResult,
    loopbackOrigin: String? = null
): HarmonyBiliScanResult {
    val (payload, cookies) = fetchBiliPassport(code = code, loopbackOrigin = loopbackOrigin)
    return parseHarmonyLoginPoll(payload, cookies)
}

private suspend fun fetchBiliPassport(
    code: QrGenerateResult?,
    loopbackOrigin: String?
): Pair<kotlinx.serialization.json.JsonObject, HarmonyBiliCredentials?> = coroutineScope {
    val logicalUrl = if (code == null) {
        "$BILI_PASSPORT_QR_BASE/generate"
    } else {
        "$BILI_PASSPORT_QR_BASE/poll?qrcode_key=${code.qrcodeKey}"
    }
    val transportUrl = if (!loopbackOrigin.isNullOrBlank()) {
        loopbackOrigin.trimEnd('/') + logicalUrl.removePrefix("https://passport.bilibili.com")
    } else {
        logicalUrl
    }
    val call = RcpCall()
    try {
        call.start(
            scope = this,
            url = transportUrl,
            method = "GET",
            headers = mapOf(
                "Referer" to "https://www.bilibili.com/",
                "Accept" to "application/json"
            ),
            body = null,
            timeout = 15000u
        )
        val head = call.head.await()
        check(head.status == 200) { "B 站登录接口暂不可用 (HTTP ${head.status})" }
        val cookies = parseHarmonySetCookieCredentials(head.setCookies)
        val buffer = mutableListOf<ByteArray>()
        var total = 0
        while (true) {
            val chunk = call.read() ?: break
            total += chunk.size
            check(total <= BILI_PASSPORT_MAX_BYTES) { "登录响应过大" }
            buffer.add(chunk)
        }
        val bytes = ByteArray(total)
        var offset = 0
        for (chunk in buffer) {
            chunk.copyInto(bytes, offset)
            offset += chunk.size
        }
        try {
            val json = Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true)).jsonObject
            json to cookies
        } finally {
            bytes.fill(0)
        }
    } finally {
        call.cancel()
    }
}

internal fun renderHarmonyQrBitmap(session: QrGenerateResult, sizePx: Int = 512): ImageBitmap =
    renderQrMatrixBitmap(encodeQrMatrix(session.url.encodeToByteArray()), sizePx)

internal fun renderQrMatrixBitmap(matrix: Array<BooleanArray>, sizePx: Int = 512): ImageBitmap {
    val modules = matrix.size
    val quiet = 4
    val total = modules + quiet * 2
    val scale = (sizePx / total).coerceAtLeast(2)
    val dim = total * scale
    val surface = Surface.makeRasterN32Premul(dim, dim)
    val canvas = surface.canvas
    canvas.clear(Color.WHITE)
    val paint = Paint().apply {
        color = Color.BLACK
        isAntiAlias = false
    }
    for (y in 0 until modules) {
        val row = matrix[y]
        for (x in 0 until modules) {
            if (row[x]) {
                val left = ((x + quiet) * scale).toFloat()
                val top = ((y + quiet) * scale).toFloat()
                canvas.drawRect(Rect.makeXYWH(left, top, scale.toFloat(), scale.toFloat()), paint)
            }
        }
    }
    return surface.makeImageSnapshot().toComposeImageBitmap()
}

// 精简标准 ISO/IEC 18004 QR 矩阵编码器（Byte 模式，ECC 级别 M，支持 Version 1..12，最大 287 字节）。
internal fun encodeQrMatrix(data: ByteArray): Array<BooleanArray> {
    val spec = QR_M_SPECS.firstOrNull { data.size <= it.maxBytes }
        ?: error("二维码内容过长 (${data.size} bytes)")
    val version = spec.version
    val size = version * 4 + 17

    // 1. 构造数据码字（Byte 模式 0100 + 长度字段 + 数据 + 终止符 + 对齐 + 交替填充 0xEC/0x11）
    val bitBuf = ArrayList<Boolean>(spec.totalDataBytes * 8)
    fun appendBits(value: Int, count: Int) {
        for (i in count - 1 downTo 0) {
            bitBuf.add(((value ushr i) and 1) != 0)
        }
    }
    appendBits(0b0100, 4)
    val countBits = if (version <= 9) 8 else 16
    appendBits(data.size, countBits)
    for (b in data) appendBits(b.toInt() and 0xFF, 8)
    val capacityBits = spec.totalDataBytes * 8
    val terminator = minOf(4, capacityBits - bitBuf.size)
    appendBits(0, terminator)
    while (bitBuf.size % 8 != 0) bitBuf.add(false)
    var padIdx = 0
    while (bitBuf.size < capacityBits) {
        appendBits(if (padIdx % 2 == 0) 0xEC else 0x11, 8)
        padIdx++
    }
    val dataCodewords = ByteArray(spec.totalDataBytes) { idx ->
        var v = 0
        for (b in 0 until 8) {
            v = (v shl 1) or if (bitBuf[idx * 8 + b]) 1 else 0
        }
        v.toByte()
    }

    // 2. 分块并生成 Reed-Solomon 纠错码字后交织
    val totalBlocks = spec.g1Blocks + spec.g2Blocks
    val dataBlocks = ArrayList<ByteArray>(totalBlocks)
    val eccBlocks = ArrayList<ByteArray>(totalBlocks)
    val generator = rsGeneratorPoly(spec.eccPerBlock)
    var pos = 0
    repeat(spec.g1Blocks) {
        val block = dataCodewords.copyOfRange(pos, pos + spec.g1DataBytes)
        pos += spec.g1DataBytes
        dataBlocks.add(block)
        eccBlocks.add(rsComputeRemainder(block, generator))
    }
    repeat(spec.g2Blocks) {
        val block = dataCodewords.copyOfRange(pos, pos + spec.g2DataBytes)
        pos += spec.g2DataBytes
        dataBlocks.add(block)
        eccBlocks.add(rsComputeRemainder(block, generator))
    }

    val interleaved = ArrayList<Int>(spec.totalDataBytes + totalBlocks * spec.eccPerBlock)
    val maxDataLen = maxOf(spec.g1DataBytes, spec.g2DataBytes)
    for (i in 0 until maxDataLen) {
        for (block in dataBlocks) {
            if (i < block.size) interleaved.add(block[i].toInt() and 0xFF)
        }
    }
    for (i in 0 until spec.eccPerBlock) {
        for (block in eccBlocks) {
            interleaved.add(block[i].toInt() and 0xFF)
        }
    }

    // 3. 放置功能图形（定位图形、分隔符、校正图形、定时图形、格式与版本信息预留）
    val modules = Array(size) { BooleanArray(size) }
    val isFunction = Array(size) { BooleanArray(size) }

    fun setFunction(x: Int, y: Int, dark: Boolean) {
        modules[y][x] = dark
        isFunction[y][x] = true
    }

    fun drawFinder(cx: Int, cy: Int) {
        for (dy in -4..4) {
            for (dx in -4..4) {
                val x = cx + dx
                val y = cy + dy
                if (x in 0 until size && y in 0 until size) {
                    val dist = maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy))
                    setFunction(x, y, dist != 2 && dist != 4)
                }
            }
        }
    }

    drawFinder(3, 3)
    drawFinder(size - 4, 3)
    drawFinder(3, size - 4)

    for (i in 0 until size) {
        if (!isFunction[6][i]) setFunction(i, 6, i % 2 == 0)
        if (!isFunction[i][6]) setFunction(6, i, i % 2 == 0)
    }

    val alignPos = alignmentPositions(version)
    for (cy in alignPos) {
        for (cx in alignPos) {
            if ((cx == 6 && cy == 6) || (cx == 6 && cy == size - 7) || (cx == size - 7 && cy == 6)) continue
            for (dy in -2..2) {
                for (dx in -2..2) {
                    setFunction(cx + dx, cy + dy, maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy)) != 1)
                }
            }
        }
    }

    // 预留格式信息与版本信息区域
    for (i in 0..8) {
        if (i != 6) {
            setFunction(8, i, false)
            setFunction(i, 8, false)
        }
    }
    for (i in size - 8 until size) {
        setFunction(8, i, false)
        setFunction(i, 8, false)
    }
    setFunction(8, size - 8, true) // 固定暗模块

    if (version >= 7) {
        drawVersionBits(version, size, ::setFunction)
    }

    // 4. 蛇形填充交织比特流
    var bitIndex = 0
    val totalBits = interleaved.size * 8
    var upward = true
    var right = size - 1
    while (right >= 1) {
        if (right == 6) right--
        for (vert in 0 until size) {
            val y = if (upward) size - 1 - vert else vert
            for (j in 0..1) {
                val x = right - j
                if (!isFunction[y][x]) {
                    val dark = if (bitIndex < totalBits) {
                        ((interleaved[bitIndex ushr 3] ushr (7 - (bitIndex and 7))) and 1) != 0
                    } else false
                    modules[y][x] = dark
                    bitIndex++
                }
            }
        }
        upward = !upward
        right -= 2
    }

    // 5. 选取 8 种掩码中罚分最低的一种并写入格式信息
    var bestMask = 0
    var bestPenalty = Int.MAX_VALUE
    var bestMatrix = modules
    for (mask in 0..7) {
        val candidate = Array(size) { y -> modules[y].copyOf() }
        applyMask(candidate, isFunction, mask)
        drawFormatBits(candidate, size, mask)
        val penalty = maskPenalty(candidate)
        if (penalty < bestPenalty) {
            bestPenalty = penalty
            bestMask = mask
            bestMatrix = candidate
        }
    }
    return bestMatrix
}

private data class QrSpec(
    val version: Int,
    val maxBytes: Int,
    val totalDataBytes: Int,
    val eccPerBlock: Int,
    val g1Blocks: Int,
    val g1DataBytes: Int,
    val g2Blocks: Int,
    val g2DataBytes: Int
)

// ISO/IEC 18004 Table 9 — ECC Level M, Version 1..12
private val QR_M_SPECS = listOf(
    QrSpec(1, 14, 16, 10, 1, 16, 0, 0),
    QrSpec(2, 26, 28, 16, 1, 28, 0, 0),
    QrSpec(3, 42, 44, 26, 1, 44, 0, 0),
    QrSpec(4, 62, 64, 18, 2, 32, 0, 0),
    QrSpec(5, 84, 86, 24, 2, 43, 0, 0),
    QrSpec(6, 106, 108, 16, 4, 27, 0, 0),
    QrSpec(7, 122, 124, 18, 4, 31, 0, 0),
    QrSpec(8, 152, 154, 22, 2, 38, 2, 39),
    QrSpec(9, 180, 182, 22, 3, 36, 2, 37),
    QrSpec(10, 213, 216, 26, 4, 43, 1, 44),
    QrSpec(11, 251, 254, 30, 1, 50, 4, 51),
    QrSpec(12, 287, 290, 22, 6, 36, 2, 37)
)

private fun alignmentPositions(version: Int): IntArray = when (version) {
    1 -> intArrayOf()
    2 -> intArrayOf(6, 18)
    3 -> intArrayOf(6, 22)
    4 -> intArrayOf(6, 26)
    5 -> intArrayOf(6, 30)
    6 -> intArrayOf(6, 34)
    7 -> intArrayOf(6, 22, 38)
    8 -> intArrayOf(6, 24, 42)
    9 -> intArrayOf(6, 26, 46)
    10 -> intArrayOf(6, 28, 50)
    11 -> intArrayOf(6, 30, 54)
    12 -> intArrayOf(6, 32, 58)
    else -> intArrayOf()
}

private fun gfMul(a: Int, b: Int): Int {
    var x = a
    var y = b
    var z = 0
    repeat(8) {
        if ((y and 1) != 0) z = z xor x
        val hi = (x and 0x80) != 0
        x = (x shl 1) and 0xFF
        if (hi) x = x xor 0x1D
        y = y ushr 1
    }
    return z
}

private fun rsGeneratorPoly(degree: Int): IntArray {
    val poly = IntArray(degree)
    poly[degree - 1] = 1
    var root = 1
    repeat(degree) {
        for (j in 0 until degree) {
            poly[j] = gfMul(poly[j], root)
            if (j + 1 < degree) poly[j] = poly[j] xor poly[j + 1]
        }
        root = gfMul(root, 0x02)
    }
    return poly
}

private fun rsComputeRemainder(data: ByteArray, generator: IntArray): ByteArray {
    val result = IntArray(generator.size)
    for (b in data) {
        val factor = (b.toInt() and 0xFF) xor result[0]
        for (i in 0 until result.size - 1) result[i] = result[i + 1]
        result[result.size - 1] = 0
        for (i in generator.indices) {
            result[i] = result[i] xor gfMul(generator[i], factor)
        }
    }
    return ByteArray(result.size) { result[it].toByte() }
}

private fun applyMask(matrix: Array<BooleanArray>, isFunction: Array<BooleanArray>, mask: Int) {
    val size = matrix.size
    for (y in 0 until size) {
        for (x in 0 until size) {
            if (isFunction[y][x]) continue
            val invert = when (mask) {
                0 -> (x + y) % 2 == 0
                1 -> y % 2 == 0
                2 -> x % 3 == 0
                3 -> (x + y) % 3 == 0
                4 -> ((y / 2) + (x / 3)) % 2 == 0
                5 -> (x * y) % 2 + (x * y) % 3 == 0
                6 -> ((x * y) % 2 + (x * y) % 3) % 2 == 0
                7 -> ((x + y) % 2 + (x * y) % 3) % 2 == 0
                else -> false
            }
            if (invert) matrix[y][x] = !matrix[y][x]
        }
    }
}

// ECC Level M 格式指示位为 00
private fun drawFormatBits(matrix: Array<BooleanArray>, size: Int, mask: Int) {
    val data = (0b00 shl 3) or mask
    var rem = data
    repeat(10) { rem = (rem shl 1) xor ((rem ushr 9) * 0x537) }
    val bits = ((data shl 10) or rem) xor 0x5412

    for (i in 0..5) matrix[i][8] = ((bits ushr i) and 1) != 0
    matrix[7][8] = ((bits ushr 6) and 1) != 0
    matrix[8][8] = ((bits ushr 7) and 1) != 0
    matrix[8][7] = ((bits ushr 8) and 1) != 0
    for (i in 9..14) matrix[8][14 - i] = ((bits ushr i) and 1) != 0

    for (i in 0..7) matrix[8][size - 1 - i] = ((bits ushr i) and 1) != 0
    for (i in 8..14) matrix[size - 15 + i][8] = ((bits ushr i) and 1) != 0
    matrix[size - 8][8] = true
}

private fun drawVersionBits(version: Int, size: Int, setFn: (Int, Int, Boolean) -> Unit) {
    var rem = version
    repeat(12) { rem = (rem shl 1) xor ((rem ushr 11) * 0x1F25) }
    val bits = (version shl 12) or rem
    for (i in 0 until 18) {
        val dark = ((bits ushr i) and 1) != 0
        val a = size - 11 + i % 3
        val b = i / 3
        setFn(a, b, dark)
        setFn(b, a, dark)
    }
}

private fun maskPenalty(matrix: Array<BooleanArray>): Int {
    val size = matrix.size
    var penalty = 0
    for (y in 0 until size) {
        var runColor = matrix[y][0]
        var runLen = 1
        for (x in 1 until size) {
            if (matrix[y][x] == runColor) {
                runLen++
                if (runLen == 5) penalty += 3 else if (runLen > 5) penalty += 1
            } else {
                runColor = matrix[y][x]
                runLen = 1
            }
        }
    }
    for (x in 0 until size) {
        var runColor = matrix[0][x]
        var runLen = 1
        for (y in 1 until size) {
            if (matrix[y][x] == runColor) {
                runLen++
                if (runLen == 5) penalty += 3 else if (runLen > 5) penalty += 1
            } else {
                runColor = matrix[y][x]
                runLen = 1
            }
        }
    }
    for (y in 0 until size - 1) {
        for (x in 0 until size - 1) {
            val c = matrix[y][x]
            if (c == matrix[y][x + 1] && c == matrix[y + 1][x] && c == matrix[y + 1][x + 1]) {
                penalty += 3
            }
        }
    }
    return penalty
}
