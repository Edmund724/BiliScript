package com.biliscript.android.ui.widgets

import com.biliscript.mobile.widgets.NativeWidgetKind
import androidx.compose.runtime.Immutable
import com.biliscript.android.ReaderHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject

internal const val ANKI_TSV_MIME_TYPE: String = "text/tab-separated-values"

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
    @SerialName("invalid")
    data class Invalid(val lines: List<String>) : NativeWidgetResult
}

@Serializable
internal data class AnkiExport(val filename: String, val content: String)

private val widgetJson = Json {
    classDiscriminator = "kind"
    encodeDefaults = true
    explicitNulls = false
}

internal suspend fun ReaderHost.parseNativeWidgetBlock(
    kind: NativeWidgetKind,
    rawText: String
): NativeWidgetResult = withContext(Dispatchers.Default) {
    val args = JSONArray().put(kind.wireName).put(rawText)
    widgetJson.decodeFromString<NativeWidgetResult>(dispatch("parseNativeWidgetBlock", args))
}

internal suspend fun ReaderHost.buildAnkiExport(
    data: NativeCardsData,
    videoTitle: String
): AnkiExport = withContext(Dispatchers.Default) {
    val args = JSONArray().put(JSONObject(widgetJson.encodeToString(data))).put(videoTitle)
    widgetJson.decodeFromString<AnkiExport>(dispatch("buildAnkiExport", args))
}
