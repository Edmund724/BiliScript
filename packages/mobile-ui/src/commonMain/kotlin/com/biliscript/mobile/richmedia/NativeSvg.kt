package com.biliscript.mobile.richmedia

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.painter.Painter
import com.biliscript.mobile.theme.BiliScriptColors
import com.biliscript.mobile.theme.BiliScriptTheme

@Composable
internal fun rememberSvgPainter(source: String): Painter? {
    val colors = BiliScriptTheme.colors
    return remember(source, colors) {
        try {
            sanitizeSvg(source, colors)?.let { renderSvg(it) }
        } catch (_: Exception) {
            null
        }
    }
}

internal abstract class SvgPainter(final override val intrinsicSize: Size) : Painter() {
    protected abstract fun drawVector(canvas: Canvas)

    override fun DrawScope.onDraw() {
        scale(size.width / intrinsicSize.width, size.height / intrinsicSize.height, Offset.Zero) {
            drawVector(drawContext.canvas)
        }
    }
}

internal data class SvgDocument(val xml: String, val size: Size)

private const val MAX_SOURCE_LENGTH = 128 * 1024
private const val MAX_ELEMENTS = 2000
private const val MAX_DEPTH = 32
private const val SVG_NAMESPACE = "http://www.w3.org/2000/svg"
private val shapes = setOf("path", "rect", "circle", "ellipse", "line", "polygon", "polyline")
private val gradients = setOf("linearGradient", "radialGradient")
private val element = Regex("""<(/?)([a-zA-Z]+)([^<>]*?)(/?)>""")
private val attribute = Regex("""\s+([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
private val entity = Regex("""&(?!(?:amp|lt|gt|quot|apos);)""")
private val identifier = Regex("[A-Za-z_][A-Za-z0-9_.-]*")
private val gradientRef = Regex("""url\(#([A-Za-z_][A-Za-z0-9_.-]*)\)""")
private val simpleColor = Regex("""#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?|[A-Za-z]+|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)""")
private val separator = Regex("""[\s,]+""")
private val number = Regex("""[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?""")
private val transform = Regex("""\s*,?\s*(translate|rotate|scale|matrix|skewX|skewY)\s*\(([^()]*)\)""")
private val fontName = Regex("""[a-zA-Z0-9 ,_-]+""")

// 只重建静态图形和文字。拒绝文档声明、实体定义、CSS 及跨文档引用，避免两端 XML 解析器解释不同。
internal fun sanitizeSvg(source: String, colors: BiliScriptColors): SvgDocument? {
    if (source.length > MAX_SOURCE_LENGTH || source.any { it < ' ' && it !in "\n\r\t" }) return null
    val output = StringBuilder(source.length)
    val stack = ArrayDeque<String>()
    val gradientIds = mutableSetOf<String>()
    val references = mutableSetOf<String>()
    var size: Size? = null
    var visible = false
    var count = 0
    var offset = 0
    while (offset < source.length) {
        val tag = source.indexOf('<', offset).takeIf { it >= 0 } ?: source.length
        val text = source.substring(offset, tag)
        val parent = stack.lastOrNull()
        if (parent == "text" || parent == "tspan" || parent == "title" || parent == "desc") {
            if (entity.containsMatchIn(text) || "]]>" in text) return null
            if (parent != "title" && parent != "desc" && text.isNotBlank()) visible = true
            output.append(text)
        } else if (text.isNotBlank()) return null
        if (tag == source.length) break
        if (source.startsWith("<!--", tag)) {
            val end = source.indexOf("--", tag + 4)
            if (end < 0 || source.getOrNull(end + 2) != '>') return null
            offset = end + 3
            continue
        }
        val token = element.matchAt(source, tag) ?: return null
        val (close, name, raw, empty) = token.destructured
        offset = token.range.last + 1
        if (close.isNotEmpty()) {
            if (parent != name || raw.isNotBlank() || empty.isNotEmpty()) return null
            output.append("</").append(stack.removeLast()).append('>')
            continue
        }
        if (++count > MAX_ELEMENTS || stack.size >= MAX_DEPTH) return null
        val allowed = when (parent) {
            null -> name == "svg" && size == null
            "svg", "g" -> name in shapes || name in setOf("g", "text", "title", "desc", "defs")
            "text" -> name == "tspan"
            "defs" -> name in gradients
            in gradients -> name == "stop"
            else -> false
        }
        if (!allowed) return null
        val attrs = parseAttributes(raw) ?: return null
        if (name == "svg") {
            size = viewport(attrs) ?: return null
            if ("fill" !in attrs) attrs["fill"] = colors.textPrimary.toCssHex()
        }
        if (name in gradients && !gradientIds.add(attrs["id"] ?: return null)) return null
        if (name in shapes) {
            if (!validShape(name, attrs)) return null
            visible = true
        }
        output.append('<').append(name)
        for ((key, value) in attrs) {
            val safe = when (key) {
                "xmlns" -> value.takeIf { name == "svg" && it == SVG_NAMESPACE }
                "viewBox" -> value.takeIf { name == "svg" }
                "fill", "stroke", "color", "stop-color" -> {
                    val ref = gradientRef.matchEntire(value)
                    if (ref != null && (key == "fill" || key == "stroke") && name !in gradients && name != "stop") {
                        references.add(ref.groupValues[1])
                        value
                    } else colors.paint(value)
                }
                else -> value.takeIf { validAttribute(key, value) }
            } ?: return null
            output.append(' ').append(key).append("=\"").append(safe).append('"')
        }
        output.append(empty).append('>')
        if (empty.isEmpty()) stack.addLast(name)
    }
    if (!visible || stack.isNotEmpty() || !gradientIds.containsAll(references)) return null
    return SvgDocument(output.toString(), size ?: return null)
}

private fun parseAttributes(raw: String): MutableMap<String, String>? {
    val result = mutableMapOf<String, String>()
    var cursor = 0
    while (cursor < raw.length) {
        val item = attribute.matchAt(raw, cursor)
            ?: return result.takeIf { raw.substring(cursor).isBlank() }
        val (name, doubleQuoted, singleQuoted) = item.destructured
        val value = doubleQuoted.ifEmpty { singleQuoted }.trim()
        if (value.isEmpty() || result.put(name, value) != null) return null
        cursor = item.range.last + 1
    }
    return result
}

private fun viewport(attrs: MutableMap<String, String>): Size? {
    val box = attrs["viewBox"]?.let {
        val fields = it.split(separator)
        if (fields.size != 4 || !fields.all { v -> v.isNumber() }) return null
        Size(fields[2].toFloat(), fields[3].toFloat()).takeIf { s -> !s.isEmpty() } ?: return null
    }
    fun dimension(key: String, fallback: Float?): Float? {
        val raw = attrs[key]
        if (raw == null || raw == "100%") return fallback
        return raw.removeSuffix("px").takeIf { it.isNumber() }?.toFloat()?.takeIf { it > 0f }
    }
    val width = dimension("width", box?.width) ?: return null
    val height = dimension("height", box?.height) ?: return null
    attrs["width"] = width.toString()
    attrs["height"] = height.toString()
    return Size(width, height)
}

private fun String.isNumber() = length <= 24 && number.matches(this) && toFloat() in -100_000f..100_000f

private fun validShape(name: String, attrs: Map<String, String>): Boolean = when (name) {
    "rect" -> "width" in attrs && "height" in attrs
    "circle" -> "r" in attrs
    "ellipse" -> "rx" in attrs && "ry" in attrs
    "line" -> attrs.keys.any { it in setOf("x1", "x2", "y1", "y2") }
    "path" -> "d" in attrs
    else -> "points" in attrs
}

private fun validAttribute(key: String, value: String): Boolean = when (key) {
    "id" -> identifier.matches(value)
    "d" -> validPath(value)
    "points" -> value.split(separator).let { it.size >= 4 && it.size % 2 == 0 && it.all(String::isNumber) }
    "transform", "gradientTransform" -> validTransform(value)
    "gradientUnits" -> value == "userSpaceOnUse" || value == "objectBoundingBox"
    "fill-rule" -> value == "evenodd" || value == "nonzero"
    "stroke-linejoin" -> value == "round" || value == "miter" || value == "bevel"
    "stroke-linecap" -> value == "round" || value == "butt" || value == "square"
    "stroke-dasharray" -> value == "none" || value.split(separator).all { it.isNumber() && it.toFloat() > 0 }
    "font-family" -> fontName.matches(value)
    "font-weight" -> value == "normal" || value == "bold" || value.toIntOrNull()?.let { it in 100..900 } == true
    "font-style" -> value == "normal" || value == "italic"
    "text-anchor" -> value == "start" || value == "middle" || value == "end"
    "width", "height", "r", "rx", "ry", "font-size", "stroke-width" ->
        value.removeSuffix("px").removeSuffix("%").let { it.isNumber() && it.toFloat() >= 0 }
    "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "fx", "fy", "dx", "dy", "offset",
    "stroke-dashoffset", "stroke-miterlimit", "fill-opacity", "stroke-opacity", "stop-opacity", "opacity" ->
        value.removeSuffix("%").removeSuffix("px").isNumber()
    else -> false
}

private fun validTransform(value: String): Boolean {
    var index = 0
    while (index < value.length) {
        val match = transform.matchAt(value, index) ?: return false
        val (operation, args) = match.destructured
        val fields = args.trim().split(separator)
        if (!fields.all { it.isNumber() }) return false
        val valid = when (operation) {
            "matrix" -> fields.size == 6
            "rotate" -> fields.size == 1 || fields.size == 3
            "scale", "translate" -> fields.size in 1..2
            else -> fields.size == 1
        }
        if (!valid) return false
        index = match.range.last + 1
    }
    return true
}

// 两个绘图库都可能忽略残缺的路径并继续绘制其余部分。
private fun validPath(path: String): Boolean {
    if (path.first().uppercaseChar() != 'M') return false
    var index = 0
    var count = 0
    var arity = 0
    while (index < path.length) {
        val char = path[index]
        if (char.isWhitespace() || char == ',') {
            index++
        } else if (char.isLetter()) {
            if (arity > 0 && (count == 0 || count % arity != 0)) return false
            arity = when (char.uppercaseChar()) {
                'M', 'L', 'T' -> 2
                'H', 'V' -> 1
                'Q', 'S' -> 4
                'C' -> 6
                'A' -> 7
                'Z' -> 0
                else -> return false
            }
            count = 0
            index++
        } else {
            if (arity == 0) return false
            val arg = number.matchAt(path, index) ?: return false
            if (!arg.value.isNumber()) return false
            if (arity == 7 && count % arity in 3..4 && arg.value != "0" && arg.value != "1") return false
            count++
            index = arg.range.last + 1
        }
    }
    return arity == 0 || count > 0 && count % arity == 0
}

private fun BiliScriptColors.paint(value: String): String? {
    return when (value) {
        "currentColor", "var(--foreground)" -> textPrimary
        "var(--muted-foreground)" -> textSecondary
        "var(--primary)" -> accent
        "var(--background)", "var(--primary-foreground)" -> card
        "var(--card)" -> canvas
        "var(--border)", "var(--card-border)" -> border.compositeOver(card)
        "var(--success)" -> success
        "var(--warning)" -> warn
        "var(--error)" -> danger
        else -> {
            val series = value.removePrefix("var(--chart-").removeSuffix(")").toIntOrNull()
            if (series == null || value != "var(--chart-$series)") return value.takeIf(simpleColor::matches)
            chartSeries.getOrNull(series - 1) ?: return null
        }
    }.toCssHex()
}
