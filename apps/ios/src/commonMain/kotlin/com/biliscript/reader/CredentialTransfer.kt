package com.biliscript.reader

import com.biliscript.mobile.settings.ProviderFamily
import com.biliscript.mobile.settings.TransferEntry
import com.biliscript.mobile.settings.TransferStep
import kotlinx.serialization.json.*
import kotlin.uuid.Uuid

internal class CredentialTarget(val id: String, val family: ProviderFamily, val entry: TransferEntry)

internal class CredentialPreview(val token: String, val targets: Map<Int, CredentialTarget>, skippedCount: Int) {
    val review = TransferStep.Review(targets.values.map { it.entry }, skippedCount)
}

private fun ConfigurationSnapshot.models(family: ProviderFamily): SavedModels = when (family) {
    ProviderFamily.AI -> chat
    ProviderFamily.ASR -> transcription
    ProviderFamily.SEARCH -> search
}

// 只给配置 worker 提供本次涉及的服务。判断“保留”时仅回填二维码本身已经携带且与本机一致的值。
private fun ConfigurationSnapshot.baseline(rows: List<JsonObject>) = buildJsonObject {
    ProviderFamily.entries.forEach { family ->
        putJsonArray(family.wireValue) {
            rows.filter { it.string("kind") == family.wireValue }.forEach item@ { row ->
                val local = models(family).items.find { it.providerId == row.string("id") } ?: return@item
                val incoming = row["apiKey"]
                val safe = local.configurationRow(family)
                val keep = row["baseUrl"] == safe["baseUrl"] && incoming?.jsonPrimitive?.content == local.apiKey
                add(if (keep) JsonObject(safe + ("apiKey" to checkNotNull(incoming))) else safe)
            }
        }
    }
}

internal suspend fun CoreReader.previewCredentials(
    saved: ConfigurationSnapshot, text: String, expiresAtMillis: Long
): CredentialPreview {
    val rows = text.asObject().getValue("entries").jsonArray.map { it.jsonObject }
    val token = Uuid.random().toString()
    val eligible = eligibleChatIds(rows.filter { it.string("kind") == "ai" })
    val baseline = saved.baseline(rows)
    val result = evaluateWorker(buildJsonObject {
        put("text", text)
        put("token", token)
        put("expires", expiresAtMillis)
    }, """
        return JSON.stringify(await biliscriptCore.settings.previewTransfer(input.token, input.text, input.expires));
    """, WorkerSettings(baseline))
    val targets = Json.parseToJsonElement(result).jsonArray.mapNotNull { item ->
        val row = item.jsonObject
        val index = row.getValue("index").jsonPrimitive.int
        val incoming = rows[index]
        val kind = row.string("kind")
        if (kind == "ai" && incoming.string("id") !in eligible) return@mapNotNull null
        val family = ProviderFamily.entries.singleOrNull { it.wireValue == kind } ?: return@mapNotNull null
        val protocol = incoming.string(if (family == ProviderFamily.AI) "protocol" else "type")
        val endpoint = row.string("baseUrl")
        if (!supportsConfiguration(family, protocol, endpoint)) return@mapNotNull null
        index to CredentialTarget(incoming.string("id"), family,
            TransferEntry(index, kind, row.string("name"), endpoint, row.string("previousBaseUrl"), row.string("status")))
    }.toMap()
    return CredentialPreview(token, targets, rows.size - targets.size)
}

internal suspend fun CoreReader.cancelCredentials(preview: CredentialPreview) {
    evaluateWorker(buildJsonObject { put("token", preview.token) }, """
        await biliscriptCore.settings.cancelTransfer(input.token);
        return "";
    """)
}

internal suspend fun CoreReader.confirmCredentials(
    saved: ConfigurationSnapshot, preview: CredentialPreview, selection: TransferStep.Review.Confirmation
): ConfigurationUpdate {
    val selected = selection.selected.map { preview.targets.getValue(it) }
    val snapshot = WorkerSettings(saved.baseline(selected.map { target ->
        buildJsonObject {
            put("kind", target.family.wireValue)
            put("id", target.id)
        }
    }))
    evaluateWorker(buildJsonObject {
        put("token", preview.token)
        putJsonArray("selected") { selection.selected.forEach { add(it) } }
        putJsonArray("replacements") { selection.replacements.forEach { add(it) } }
    }, """
        await biliscriptCore.settings.confirmTransfer(input.token, input.selected, input.replacements);
        return "";
    """, snapshot)
    val inputs = selected.map { target ->
        val rows = snapshot.config.getValue(target.family.wireValue).jsonArray
        val item = rows.single { it.jsonObject.string("id") == target.id }.jsonObject
        val input = checkNotNull(item.toModelInput(saved.models(target.family), target.family, null, null))
        check(input.providerId == target.id && input.endpoint == target.entry.baseUrl && input.replacementKey.isNotEmpty())
        target.family to input
    }.groupBy({ it.first }, { it.second })
    return ConfigurationUpdate(inputs[ProviderFamily.AI].orEmpty(), inputs[ProviderFamily.ASR].orEmpty(),
        inputs[ProviderFamily.SEARCH].orEmpty(), null, null)
}
