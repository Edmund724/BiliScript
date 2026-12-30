package com.biliscript.reader

import com.biliscript.mobile.core.decodeNativeWidgetResult
import com.biliscript.mobile.widgets.NativeWidgetKind
import com.biliscript.mobile.widgets.NativeWidgetResult
import com.biliscript.mobile.widgets.UI_EXPR_FALLBACK
import com.biliscript.mobile.widgets.UiEvalResult
import com.biliscript.mobile.widgets.UiValue
import com.biliscript.mobile.widgets.createInitialUiState
import com.biliscript.mobile.widgets.evaluateUiExpression
import com.biliscript.mobile.widgets.formatUiNumber
import com.biliscript.mobile.widgets.interpolateUiTemplate
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class UiWidgetTest {
    @Test
    fun fenceLanguageMapsBiliscriptUi() {
        assertEquals(NativeWidgetKind.UI, NativeWidgetKind.fromFenceLanguage("biliscript-ui"))
    }

    @Test
    fun kotlinEvaluatorMatchesCorePrecedenceFunctionsAndSafety() {
        val env = mapOf(
            "a" to UiValue.Num(2.0),
            "b" to UiValue.Num(3.0),
            "c" to UiValue.Num(4.0),
            "ok" to UiValue.Bool(true),
            "plan" to UiValue.Str("pro"),
            "tasks" to UiValue.Checklist(listOf("t1", "t2"))
        )
        assertEquals(UiEvalResult.Ok(UiValue.Num(14.0), "14"), evaluateUiExpression("a + b * c", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(20.0), "20"), evaluateUiExpression("(a + b) * c", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(10.0), "10"), evaluateUiExpression("!ok ? 0 : a < b && c >= 4 ? 10 : 20", env))
        assertEquals(UiEvalResult.Ok(UiValue.Str("专业版"), "专业版"), evaluateUiExpression("""plan == "pro" ? "专业版" : "基础版"""", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(50.0), "50"), evaluateUiExpression("tasks / 4 * 100", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(12.35), "12.35"), evaluateUiExpression("round(abs(-12.345), 2)", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(10.0), "10"), evaluateUiExpression("clamp(15, 0, 10)", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(9.0), "9"), evaluateUiExpression("sum(a, b, c)", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(3.0), "3"), evaluateUiExpression("avg(a, b, c)", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(2.0), "2"), evaluateUiExpression("min(a, b, c)", env))
        assertEquals(UiEvalResult.Ok(UiValue.Num(4.0), "4"), evaluateUiExpression("max(a, b, c)", env))

        val invalidExprs = listOf(
            "10 / 0",
            "10 % 0",
            "missing + 1",
            "constructor",
            "__proto__",
            "a.b",
            "a[0]",
            """eval("1+1")""",
            "clamp(5, 10, 2)",
            "(".repeat(20) + "1" + ")".repeat(20)
        )
        for (expr in invalidExprs) {
            assertEquals("Expected Invalid for $expr", UiEvalResult.Invalid, evaluateUiExpression(expr, env))
        }

        assertEquals("合计 5 元（--）", interpolateUiTemplate("合计 {{a + b}} 元（{{1 / 0}}）", env))
        assertEquals("1,234.5", formatUiNumber(1234.5, format = "currency"))
        assertEquals("¥1,234.5", formatUiNumber(1234.5, format = "currency", unit = "¥"))
        assertEquals(UI_EXPR_FALLBACK, formatUiNumber(Double.NaN))
    }

    @Test
    fun workerDecodesBiliscriptUiPayloadEndToEnd() = runBlocking {
        DesktopSession { }.use { host ->
            val raw = """
                {
                  "title": "预算分配",
                  "state": {
                    "total": {"type": "number", "value": 5000, "min": 1000, "max": 20000, "step": 500},
                    "ratio": {"type": "number", "value": 30, "min": 10, "max": 70, "step": 5}
                  },
                  "body": [
                    {"type": "slider", "id": "total", "bind": "total", "label": "月预算", "min": 1000, "max": 20000, "step": 500, "unit": "元"},
                    {"type": "grid", "columns": 2, "children": [
                      {"type": "metric", "label": "储蓄", "expr": "round(total * ratio / 100)", "unit": "元"},
                      {"type": "timestamp", "seconds": 95, "label": "讲解"}
                    ]}
                  ]
                }
            """.trimIndent()
            val payload = host.reader.parseWidgetPayload(NativeWidgetKind.UI.wireName, raw)
            val result = decodeNativeWidgetResult(payload)
            assertTrue("Expected Ui result, got $result", result is NativeWidgetResult.Ui)
            val data = (result as NativeWidgetResult.Ui).data
            assertEquals("预算分配", data.title)
            assertEquals(2, data.body.size)
            val state = createInitialUiState(data)
            assertEquals(UiEvalResult.Ok(UiValue.Num(1500.0), "1500"), evaluateUiExpression("round(total * ratio / 100)", state))

            val invalidPayload = host.reader.parseWidgetPayload(NativeWidgetKind.UI.wireName, "{bad json")
            val invalidResult = decodeNativeWidgetResult(invalidPayload)
            assertTrue("Expected Invalid result, got $invalidResult", invalidResult is NativeWidgetResult.Invalid)
        }
    }
}
