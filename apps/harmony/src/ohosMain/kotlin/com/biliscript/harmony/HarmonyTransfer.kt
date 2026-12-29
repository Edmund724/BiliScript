package com.biliscript.harmony

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.biliscript.mobile.reader.MemoryStorage
import com.biliscript.mobile.settings.*
import kotlin.time.Clock
import kotlin.time.TimeSource
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private const val LIFETIME_MS = 600_000L
private const val INVALID_QR = "无法验证迁移二维码，请重新生成接收码并核对两端指纹。"
private const val EXPIRED = "接收码已失效，请重新接收。"

internal class HarmonyTransfer(
    private val store: HarmonyModelStore,
    private val asrStore: HarmonyAsrStore?,
    private val worker: String,
    private val scope: CoroutineScope
) {
    var step by mutableStateOf<TransferStep>(TransferStep.Idle())
        private set
    private var receiving: Job? = null

    fun cancel(message: String = "") {
        receiving?.cancel()
        receiving = null
        step = TransferStep.Idle(message)
    }

    fun start(onApplied: () -> Unit) {
        if (step !is TransferStep.Idle) return
        step = TransferStep.Busy("正在生成接收码")
        receiving = scope.launch {
            var failure = "无法创建接收码，请检查系统加密服务后重试。"
            try {
                val imported = withTimeoutOrNull(LIFETIME_MS) {
                    val expires = Clock.System.now().toEpochMilliseconds() + LIFETIME_MS
                    val receiver = HarmonyHostBridge.createReceiver()
                    val code = TransferStep.Code(receiver.substringBefore(':'), receiver.substringAfter(':'), CompletableDeferred())
                    step = code
                    val encrypted = code.scanned.await()
                    ensureActive()
                    step = TransferStep.Busy("正在验证二维码")
                    failure = INVALID_QR
                    HarmonyConfiguration(store, asrStore).receive(worker, code.text, encrypted, expires) { review ->
                        step = review
                        val confirmed = review.awaitConfirmation()
                        failure = "无法导入凭据，请检查平台配置与安全存储后重新接收。"
                        step = TransferStep.Busy("正在保存凭据")
                        confirmed
                    }
                }
                if (imported == null) {
                    step = TransferStep.Idle(EXPIRED)
                } else {
                    step = TransferStep.Idle("已保存 $imported 项凭据。")
                    onApplied()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                step = TransferStep.Idle(failure)
            }
        }
    }
}

@Composable
internal fun HarmonyTransferPanel(transfer: HarmonyTransfer, onApplied: () -> Unit) {
    val scope = rememberCoroutineScope()
    val applied by rememberUpdatedState(onApplied)
    DisposableEffect(transfer) { onDispose { transfer.cancel() } }
    TransferContent(
        step = transfer.step,
        onStart = { transfer.start { applied() } },
        onCancel = { transfer.cancel() },
        onCopy = { code -> scope.launch { HarmonyHostBridge.copyText(code) } }
    ) { code ->
        Text("请扫描电脑扩展中的迁移二维码。", style = MaterialTheme.typography.bodyMedium)
        LaunchedEffect(code) {
            val scan = HarmonyHostBridge.scanTransfer()
            ensureActive()
            val encrypted = scan.content
            when {
                scan.cancelled -> transfer.cancel("已取消扫码。")
                !scan.ok || encrypted.isNullOrBlank() -> transfer.cancel("未能读取二维码，请重新接收。")
                else -> code.scanned.complete(encrypted)
            }
        }
    }
}

private fun JsonObject.field(name: String) = getValue(name).jsonPrimitive.content
private fun JsonObject.flag(name: String) = getValue(name).jsonPrimitive.boolean

internal suspend fun HarmonyConfiguration.receive(
    worker: String,
    code: String,
    encrypted: String,
    expires: Long,
    review: suspend (TransferStep.Review) -> TransferStep.Review.Confirmation
): Int {
    val start = TimeSource.Monotonic.markNow()
    fun active() {
        check(Clock.System.now().toEpochMilliseconds() < expires && start.elapsedNow().inWholeMilliseconds < LIFETIME_MS)
    }
    active()
    val text = HarmonyHostBridge.openTransfer(code, encrypted)
    val entries = Json.parseToJsonElement(text).jsonObject.getValue("entries").jsonArray
    val storage = MemoryStorage()
    storage.replaceSettings(metadata(), null)
    val token = Uuid.random().toString()
    val caller = currentCoroutineContext().minusKey(Job)
    val selected = withIsolatedJsvm(worker, "BiliScript-Transfer", storage = storage) { js ->
        val raw = js.evaluateWorkerJson(
            buildJsonObject { put("token", token); put("text", text); put("expires", expires) },
            "return await biliscriptCore.settings.previewTransfer(input.token, input.text, input.expires);"
        )
        val candidates = Json.parseToJsonElement(raw).jsonArray.mapNotNull { element ->
            val row = element.jsonObject
            val index = row.getValue("index").jsonPrimitive.int
            val kind = row.field("kind")
            if (kind != "ai" && !(kind == "asr" && recognition != null)) return@mapNotNull null
            val input = entries[index].jsonObject
            val target = row.field("baseUrl")
            if (target != normalizeHarmonyBaseUrl(input.field("baseUrl"))) return@mapNotNull null
            if (kind == "asr" && input.field("type") == "tencent-asr" && target != HARMONY_TENCENT_ASR_BASE) {
                return@mapNotNull null
            }
            TransferEntry(index, kind, row.field("name"), target, row.field("previousBaseUrl"), row.field("status"))
        }
        check(candidates.isNotEmpty())
        val selection = withContext(caller) {
            review(TransferStep.Review(candidates, entries.size - candidates.size))
        }
        active()
        val accepted = selection.selected.map { index -> candidates.single { it.index == index } }
        js.evaluateWorkerJson(buildJsonObject {
            put("token", token)
            putJsonArray("selected") { selection.selected.forEach { add(it) } }
            putJsonArray("replace") { selection.replacements.forEach { add(it) } }
        }, """
            await biliscriptCore.settings.confirmTransfer(input.token, input.selected, input.replace);
            return "";
        """.trimIndent())
        accepted
    }
    currentCoroutineContext().ensureActive()
    active()
    val config = storage.configuration()
    val changes = selected.map { target ->
        val id = entries[target.index].jsonObject.field("id")
        val row = config.getValue(target.kind).jsonArray.single { it.jsonObject.field("id") == id }.jsonObject
        check(row.field("baseUrl") == target.baseUrl && row.field("apiKey").isNotBlank())
        target to row
    }
    saveConfirmed(changes)
    return changes.size
}

private fun HarmonyConfiguration.saveConfirmed(changes: List<Pair<TransferEntry, JsonObject>>) {
    val rollback = mutableListOf<() -> Unit>()
    try {
        models.importBatch {
            check(models.readSnapshot() == ai && recognition?.readSnapshot(ai) == asr)
            for ((target, row) in changes) {
                val id = row.field("id")
                val previous = target.previousBaseUrl.takeIf { it.isNotEmpty() }
                val editing = previous?.let { id }
                val asset = if (target.kind == "ai") models.assetFor(id) else checkNotNull(recognition).assetFor(id)
                rollback += asset.prepareRollback(previous)
                if (target.kind == "ai") {
                    val names = row.getValue("models").jsonArray.map { it.jsonPrimitive.content }
                    val input = HarmonyProviderInput(
                        id, row.field("name"), row.field("presetId"), target.baseUrl, row.field("protocol"),
                        names, names.firstOrNull().orEmpty(), row.flag("enabled"), row.flag("requiresKey"), row.field("apiKey")
                    )
                    check(models.saveProvider(input, editing, selectOnSave = ai.selectedProviderId.isEmpty()))
                } else {
                    val input = HarmonyAsrInput(
                        id, row.field("name"), row.field("presetId"), row.field("type"), target.baseUrl,
                        model = row.field("model"), enabled = row.flag("enabled"), requiresKey = row.flag("requiresKey"),
                        supportsTimestamps = row.flag("supportsTimestamps"), replacementKey = row.field("apiKey")
                    )
                    check(checkNotNull(recognition).saveProvider(input, editing))
                }
                check(asset.hasKey(target.baseUrl))
            }
        }
    } catch (failure: Throwable) {
        // AssetStoreKit 不参与 ArkData 事务。失败时连同地址和凭据版本一起复原。
        for (restore in rollback.asReversed()) runCatching(restore).exceptionOrNull()?.let(failure::addSuppressed)
        throw failure
    }
}
