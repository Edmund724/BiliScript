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
                val incoming = row.getValue("apiKey")
                val safe = local.configurationRow(family)
                add(if (incoming.jsonPrimitive.content == local.apiKey) JsonObject(safe + ("apiKey" to incoming)) else safe)
            }
        }
    }
}

internal suspend fun CoreReader.previewCredentials(
    saved: ConfigurationSnapshot, text: String, expiresAtMillis: Long
): CredentialPreview {
    val rows = text.asObject().getValue("entries").jsonArray.map { it.jsonObject }
    val token = Uuid.random().toString()
    val result = evaluateWorker(buildJsonObject {
        put("text", text)
        put("token", token)
        put("expires", expiresAtMillis)
        put("baseline", saved.baseline(rows))
    }, """
        const {settings, storage} = biliscriptCore;
        $ELIGIBLE_CHAT_ROWS
        const incoming = JSON.parse(input.text).entries;
        const ids = await chatIds(incoming.filter(row => row.kind === "ai"));
        await storage.set("local", "androidConfig", input.baseline);
        const preview = await settings.previewTransfer(input.token, input.text, input.expires);
        return JSON.stringify(preview.filter(row => row.kind !== "ai" || ids.has(incoming[row.index].id)));
    """)
    val targets = Json.parseToJsonElement(result).jsonArray.mapNotNull { item ->
        val row = item.jsonObject
        val index = row.getValue("index").jsonPrimitive.int
        val incoming = rows[index]
        val kind = row.string("kind")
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
    val result = evaluateWorker(buildJsonObject {
        put("token", preview.token)
        putJsonArray("selected") { selection.selected.forEach { add(it) } }
        putJsonArray("replacements") { selection.replacements.forEach { add(it) } }
        putJsonArray("targets") {
            selected.forEach { row ->
                addJsonObject {
                    put("kind", row.family.wireValue)
                    put("id", row.id)
                }
            }
        }
    }, """
        const {settings, storage} = biliscriptCore;
        await settings.confirmTransfer(input.token, input.selected, input.replacements);
        const config = await storage.get("local", "androidConfig");
        return JSON.stringify(input.targets.map(({kind,id}) => config[kind].find(item => item.id === id)));
    """)
    val rows = Json.parseToJsonElement(result).jsonArray
    check(rows.size == selected.size)
    val inputs = rows.mapIndexed { index, item ->
        val target = selected[index]
        val input = checkNotNull(item.jsonObject.toModelInput(saved.models(target.family), target.family, null, null))
        check(input.providerId == target.id && input.endpoint == target.entry.baseUrl && input.replacementKey.isNotEmpty())
        target.family to input
    }.groupBy({ it.first }, { it.second })
    return ConfigurationUpdate(inputs[ProviderFamily.AI].orEmpty(), inputs[ProviderFamily.ASR].orEmpty(),
        inputs[ProviderFamily.SEARCH].orEmpty(), null, null)
}
