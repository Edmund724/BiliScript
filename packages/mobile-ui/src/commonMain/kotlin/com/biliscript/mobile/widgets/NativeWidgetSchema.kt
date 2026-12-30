package com.biliscript.mobile.widgets

import androidx.compose.runtime.Immutable
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
@Immutable
internal data class NativeClipItem(
    val id: String,
    val title: String,
    val summary: String,
    val from: Double,
    val to: Double
)

@Serializable
@Immutable
internal data class NativeClipsData(
    val title: String? = null,
    val highlight: String? = null,
    val clips: List<NativeClipItem>
)

@Serializable
@Immutable
internal data class NativeQuizQuestion(
    val id: String,
    val type: String,
    val question: String,
    val options: List<String>,
    val answer: List<Int>,
    val explanation: String,
    val timestamp: Double? = null
)

@Serializable
@Immutable
internal data class NativeQuizData(
    val title: String? = null,
    val questions: List<NativeQuizQuestion>
)

@Serializable
@Immutable
internal data class NativeFlashCard(
    val id: String,
    val front: String,
    val back: String,
    val timestamp: Double? = null,
    val tags: List<String> = emptyList()
)

@Serializable
@Immutable
internal data class NativeCardsData(
    val title: String? = null,
    val deck: String? = null,
    val cards: List<NativeFlashCard>
)

@Serializable
internal enum class ChartMark {
    @SerialName("line") LINE,
    @SerialName("bar") BAR,
    @SerialName("point") POINT,
    @SerialName("area") AREA,
    @SerialName("rule") RULE
}

@Serializable
@Immutable
internal data class ChartSeries(
    val type: ChartMark,
    val name: String,
    val values: List<Double?>
)

@Serializable
@Immutable
internal data class ChartTick(val value: Double, val label: String)

@Serializable
@Immutable
internal data class NativeChartData(
    val title: String,
    val unit: String,
    val sample: Boolean,
    val labels: List<String>,
    val positions: List<Double>,
    val timestamps: List<Double?>,
    val min: Double,
    val max: Double,
    val ticks: List<ChartTick>,
    val barWidth: Double,
    val stacked: Boolean,
    val series: List<ChartSeries>
)

@Serializable
@Immutable
internal data class FlowStep(
    val label: String,
    val detail: String,
    val path: List<Int>,
    val timestamp: Double? = null
)

@Serializable
@Immutable
internal data class NativeFlowData(
    val title: String,
    val parameter: String,
    val nodes: List<String>,
    val steps: List<FlowStep>
)

@Serializable
@Immutable
internal data class NativeUiStateDecl(
    val type: String,
    val value: JsonElement,
    val min: Double? = null,
    val max: Double? = null,
    val step: Double? = null,
    val options: List<String> = emptyList()
)

@Serializable
@Immutable
internal data class NativeUiTableCell(
    val text: String? = null,
    val expr: String? = null,
    val tone: String? = null
)

@Serializable
@Immutable
internal data class NativeUiSelectOption(
    val value: String,
    val label: String
)

@Serializable
@Immutable
internal data class NativeUiChecklistItem(
    val id: String,
    val label: String,
    val detail: String? = null
)

@Serializable
@Immutable
internal data class NativeUiNode(
    val type: String,
    val id: String? = null,
    val bind: String? = null,
    val title: String? = null,
    val subtitle: String? = null,
    val label: String? = null,
    val content: String? = null,
    val description: String? = null,
    val expr: String? = null,
    val value: JsonElement? = null,
    val unit: String? = null,
    val format: String? = null,
    val decimals: Int? = null,
    val delta: String? = null,
    val deltaExpr: String? = null,
    val tone: String? = null,
    val emphasis: String? = null,
    val gap: String? = null,
    val align: String? = null,
    val justify: String? = null,
    val wrap: Boolean? = null,
    val columns: JsonElement? = null,
    val rows: List<List<NativeUiTableCell>> = emptyList(),
    val max: Double? = null,
    val maxExpr: String? = null,
    val showPercent: Boolean? = null,
    val seconds: Double? = null,
    val min: Double? = null,
    val step: Double? = null,
    val options: List<NativeUiSelectOption> = emptyList(),
    val items: List<NativeUiChecklistItem> = emptyList(),
    val children: List<NativeUiNode> = emptyList()
)

@Serializable
@Immutable
internal data class NativeUiData(
    val title: String? = null,
    val subtitle: String? = null,
    val state: Map<String, NativeUiStateDecl> = emptyMap(),
    val body: List<NativeUiNode> = emptyList()
)

@Serializable
internal sealed interface NativeWidgetResult {
    @Serializable
    @SerialName("clips")
    data class Clips(val data: NativeClipsData) : NativeWidgetResult

    @Serializable
    @SerialName("quiz")
    data class Quiz(val data: NativeQuizData) : NativeWidgetResult

    @Serializable
    @SerialName("cards")
    data class Cards(val data: NativeCardsData) : NativeWidgetResult

    @Serializable
    @SerialName("chart")
    data class Chart(val data: NativeChartData) : NativeWidgetResult

    @Serializable
    @SerialName("flow")
    data class Flow(val data: NativeFlowData) : NativeWidgetResult

    @Serializable
    @SerialName("ui")
    data class Ui(val data: NativeUiData) : NativeWidgetResult

    @Serializable
    @SerialName("invalid")
    data class Invalid(val lines: List<String>) : NativeWidgetResult
}
