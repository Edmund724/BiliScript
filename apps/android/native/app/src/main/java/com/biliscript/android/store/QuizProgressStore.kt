package com.biliscript.android.store

import android.content.Context
import android.util.Base64
import android.widget.Toast
import com.biliscript.mobile.reader.ReadingHistory
import com.biliscript.mobile.widgets.NativeQuizData
import com.biliscript.mobile.widgets.QuizHistory
import com.biliscript.mobile.widgets.QuizProgress
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal class QuizProgressStore(
    private val context: Context,
    private val history: ReadingHistory,
    private val scope: CoroutineScope
) {
    // 切换会话会销毁题卡，写入应随应用存活，重新打开时按点击顺序排在读取之前。
    private val io = Dispatchers.IO.limitedParallelism(1)

    fun forConversation(clip: String, id: String): (String) -> QuizHistory =
        { message -> Answer(this, clip, id, message) }

    private fun failed() {
        scope.launch(Dispatchers.Main) {
            Toast.makeText(context, "无法读写自测进度，请检查设备存储空间后重试。", Toast.LENGTH_SHORT).show()
        }
    }

    private data class Answer(
        val store: QuizProgressStore,
        val clip: String,
        val id: String,
        val message: String
    ) : QuizHistory {
        private fun fingerprint(data: NativeQuizData): String {
            val bytes = Json.encodeToString(data.questions).encodeToByteArray()
            return Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes), Base64.NO_WRAP)
        }

        override suspend fun load(block: Int, data: NativeQuizData) = withContext(store.io) {
            try {
                val record = store.history.loadQuiz(clip, id, "$message:$block")
                if (record == null || record["source"]?.jsonPrimitive?.content != fingerprint(data)) {
                    return@withContext QuizProgress()
                }
                val progress = Json.decodeFromJsonElement<QuizProgress>(record.getValue("progress"))
                require(progress.submitted.all { it in progress.selections })
                require(progress.selections.all { (index, selected) ->
                    val question = data.questions[index]
                    selected.isNotEmpty() && selected.all { it in question.options.indices } &&
                        (question.type == "multi" || selected.size == 1)
                })
                progress
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                store.failed()
                QuizProgress()
            }
        }

        override fun save(block: Int, data: NativeQuizData, progress: QuizProgress) {
            store.scope.launch(store.io) {
                try {
                    val record = if (progress.selections.isEmpty()) null else buildJsonObject {
                        put("source", fingerprint(data))
                        put("progress", Json.encodeToJsonElement(progress))
                    }
                    store.history.saveQuiz(clip, id, "$message:$block", record)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    store.failed()
                }
            }
        }
    }
}
