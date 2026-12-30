@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.biliscript.harmony

import androidx.compose.ui.res.internal.OhosAssetReader
import com.biliscript.mobile.settings.AboutInfoModel
import com.biliscript.mobile.settings.TransferStep
import com.biliscript.mobile.settings.searchSettingsEntries
import com.biliscript.mobile.theme.ReaderPalette
import com.biliscript.mobile.theme.ReaderThemeMode
import kotlin.time.Clock
import kotlin.uuid.Uuid
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private const val TEST_ADDRESS = "https://model.settings.test/v1"
private const val OLD_ADDRESS = "https://old.settings.test/v1"
private const val PROVIDER = "settings-demo"
private const val TEST_CODE = "ABCDEFGHJKLM"
private const val TEST_QR = "BS2:Wxkv9MtMEGO_sELQN4rU0vL9mFCRFpXbKi8x31VEf1ViMJY8FJkSL-0ixaEVOMtkoawgqZ5A4B_k0m8PCekdPBLor8X3b9xl8xYwlPO2njSdqTox3-mrkOoQ15P6BqjPaGwSDR5COjCEhyRJkt0Vbn8KE8xhjp5SuzWKF5ZChqlBTXi29mSQzEMfZudvBsKxL3suJl8rFbpCr3yItLC2ufS-u-zLLynRyOy9sRsj9poELsIpHLNgZ4XNejT03l1JeTU6Igm2G345OHTnraugdZQpOych_dGe3GQCf1-wS3bpyLvbE_S4lO1i8i5ejbj76VxeXlFG1iXEtb46dJwhzJnC1j66A57Tdc5Zu9lgzBMoU9J2xPp9"
private val replayAppearance = HarmonyAppearance(ReaderThemeMode.DARK, ReaderPalette.EDITORIAL, 120)

private suspend fun checkSearchAndFont() {
    val manifest = withContext(Dispatchers.Main) {
        val entries = harmonySettingsSearch(recognition = true, worker = true)
        check(searchSettingsEntries(entries, "API Key").any { it.entry.item.id == "transfer.receive" })
        check(searchSettingsEntries(entries, "MiSans").any { it.entry.item.id == "appearance.readingFont" })
        check(searchSettingsEntries(entries, "朗读").any { it.entry.item.id == "tts.platform" })
        check(searchSettingsEntries(entries, "许可").any { it.entry.item.id == "about.license" })
        check(searchSettingsEntries(entries, "版本").any { it.entry.item.id == "about.copyVersion" })
        val limited = harmonySettingsSearch(recognition = false, worker = false)
        check(limited.none { it.item.id.startsWith("tts.") })
        check(limited.none { it.item.id.startsWith("asr.") || it.item.id.startsWith("backup.") || it.item.id == "transfer.receive" })
        check(limited.any { it.item.id == "about.license" } && limited.any { it.item.id == "about.copyVersion" })
        val about = Json { ignoreUnknownKeys = true }.decodeFromString<AboutInfoModel>(
            OhosAssetReader.read("about.json").decodeToString()
        )
        check(about.licenseText.contains("MITNC-1.0") && about.tagline.orEmpty().contains("HarmonyOS"))
        val notices = OhosAssetReader.read("third-party-notices.txt").decodeToString()
        for (required in listOf("@lobehub/icons-static-svg", "simple-icons", "Google Material Symbols", "KaTeX font files", "MiSans", "Compose LaTeX", "Maradona")) {
            check(required in notices) { "缺少第三方声明: $required" }
        }
        check(OhosAssetReader.read("MiSans-LICENSE.pdf").isNotEmpty())
        check(OhosAssetReader.read("logo.png").isNotEmpty())
        val paths = checkNotNull(HarmonyHostBridge.paths.value)
        check(paths.versionName.isNotBlank() && paths.versionCode > 0)
        harmonyFontSource()
    }
    val header = "bytes ${manifest.range}/${manifest.archiveBytes}"
    check(manifest.accepts(206, header, manifest.compressedBytes))
    check(!manifest.accepts(200, header, manifest.compressedBytes))
    check(!manifest.accepts(206, "bytes 0-1/${manifest.archiveBytes}", manifest.compressedBytes))
    check(!manifest.accepts(206, header, manifest.compressedBytes - 1))

    // 原始 DEFLATE 的 hello 小样本，分别破坏压缩块和解压后的摘要。
    val compressed = "cb48cdc9c90700".hexToByteArray()
    val small = manifest.copy(compressedBytes = compressed.size.toLong(), bytes = 5,
        sha256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")
    check(small.decodeSegment(compressed).decodeToString() == "hello")
    check(runCatching { small.decodeSegment(ByteArray(compressed.size)) }.isFailure)
    check(runCatching { small.copy(sha256 = manifest.sha256).decodeSegment(compressed) }.isFailure)
}

private suspend fun checkImported(config: HarmonyConfiguration, worker: String) {
    val store = config.models
    check(store.appearance == replayAppearance)
    val saved = checkNotNull(store.authorityForSaved(PROVIDER))
    val asset = checkNotNull(saved.asset)
    check(saved.baseUrl == TEST_ADDRESS && saved.model == "model-demo")
    val imported = checkNotNull(asset.resolve(TEST_ADDRESS, saved.credentialRef))
    check(imported == "settings-example-replacement" && asset.resolve(OLD_ADDRESS, saved.credentialRef) == null)
    val raw = config.backup(worker)
    val backup = Json.parseToJsonElement(raw).jsonObject
    check(!backup.getValue("includesSecrets").jsonPrimitive.boolean)
    check(imported !in raw && saved.credentialRef !in raw && !raw.contains("cookie", ignoreCase = true))
    val row = backup.getValue("providers").jsonObject.getValue("ai").jsonArray.single().jsonObject
    check(row.getValue("baseUrl").jsonPrimitive.content == TEST_ADDRESS && row.getValue("apiKey").jsonPrimitive.content.isEmpty())
    check(backup.getValue("settings").jsonObject.getValue("readerFontSizeScale").jsonPrimitive.int == replayAppearance.scale)
}

private suspend fun seedSettings(store: HarmonyModelStore, asr: HarmonyAsrStore, worker: String) {
    store.clearAllProviders()
    asr.clearAllProviders()
    store.setAppearance(replayAppearance)
    checkSearchAndFont()
    val original = Uuid.random().toString()
    check(store.saveProvider(HarmonyProviderInput(
        PROVIDER, "原平台", "custom", OLD_ADDRESS, "openai", listOf("original"), "original", true, true, original
    )))
    val snapshot = HarmonyConfiguration(store, asr)
    val binding = checkNotNull(store.authorityForSaved(PROVIDER))
    val expires = Clock.System.now().toEpochMilliseconds() + 600_000L
    val generated = HarmonyHostBridge.createReceiver()
    check(generated.matches(Regex("[A-Z2-7]{12}:[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}")))
    val failed = runCatching { HarmonyHostBridge.openTransfer(TEST_CODE, TEST_QR.dropLast(1) + "x") }
    check(failed.isFailure)
    check(checkNotNull(binding.asset).resolve(OLD_ADDRESS, binding.credentialRef) == original)
    val cancelled = runCatching {
        snapshot.receive(worker, TEST_CODE, TEST_QR, expires) { throw CancellationException("cancel") }
    }
    check(cancelled.exceptionOrNull() is CancellationException)
    check(store.readSnapshot() == snapshot.ai && binding.asset.resolve(OLD_ADDRESS, binding.credentialRef) == original)
    val count = snapshot.receive(worker, TEST_CODE, TEST_QR, expires) { review ->
        val target = review.entries.single()
        check(target.baseUrl == TEST_ADDRESS && target.previousBaseUrl == OLD_ADDRESS)
        check(review.selected.isEmpty())
        review.setSelected(target, true)
        check(review.pendingReplacement == target && review.selected.isEmpty())
        review.resolveReplacement(true)
        review.confirm()
        review.awaitConfirmation()
    }
    check(count == 1 && binding.asset.resolve(OLD_ADDRESS, binding.credentialRef) == null)
    checkImported(HarmonyConfiguration(store, asr), worker)
}

internal suspend fun replayHarmonySettings(directory: String, bundle: String, worker: String, phase: String): String =
    ArkDatabase(directory, bundle, "configuration-replay.db").use { db ->
        val store = HarmonyModelStore(db, "replay.configuration.ai")
        val asr = HarmonyAsrStore(db, store, "replay.configuration.asr")
        when (phase) {
            "seed" -> {
                seedSettings(store, asr, worker)
                "ok seed appearance=1 search=1 font_range=1 font_hash=1 cancel=1 invalid=1 imported=1 endpoint=1 redacted=1"
            }
            "verify" -> {
                try {
                    checkImported(HarmonyConfiguration(store, asr), worker)
                    "ok verify restored=1 endpoint=1 redacted=1"
                } finally {
                    store.clearAllProviders()
                    asr.clearAllProviders()
                }
            }
            else -> error("settings phase")
        }
    }
