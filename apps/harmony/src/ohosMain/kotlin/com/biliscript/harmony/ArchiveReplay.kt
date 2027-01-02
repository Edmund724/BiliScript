package com.biliscript.harmony

import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.reader.CacheMetadata
import com.biliscript.mobile.reader.HISTORY_PAGE
import com.biliscript.mobile.reader.TrackPositionTracker
import com.biliscript.mobile.reader.VideoArchive
import kotlin.experimental.ExperimentalNativeApi
import kotlinx.serialization.json.*

private const val first = "BV1archive:1"
private const val second = "BV1archive:2"
private const val notes = """{"marks":[{"from":9,"text":"阅读 'AI'"}],"turns":[{"question":"原文？","answer":"字幕原句"}]}"""
private const val englishNotes = """{"marks":[9],"turns":[]}"""
private const val chat = """[{"key":"general","json":"[1]"},{"key":"temporary","json":"[]"}]"""

private fun analysisRow(clip: String, text: String): JsonObject {
    val value = JsonPrimitive(text).toString()
    val data = CacheMetadata("index:$clip", "index:", clip, value.encodeToByteArray().size.toLong(), 10L, 10L)
    return JsonObject(Json.encodeToJsonElement(data).jsonObject + ("json" to JsonPrimitive(value)))
}

private fun VideoArchive.openPart(clip: String) = TrackPositionTracker(
    this, clip, "两节课 📚", "O'Connor", "https://www.bilibili.com/video/BV1archive", ""
)

private fun ArkDatabase.verifyChatBindings() {
    val text = "检索 🐳 ' ? ; --"
    val name = "replay:binding"
    val ordinal = Long.MAX_VALUE.toString()
    val args = listOf(name, "blob")
    val sql = """SELECT name, CAST(value AS TEXT), CAST('$ordinal' AS INTEGER), NULL
        FROM general_index WHERE name=? AND typeof(value)=?"""
    val expected = listOf(name, text, ordinal, "")
    val before = checkNotNull(queryChat(sql, args)) { "书架 读取索引初始值" }
    var observed: List<List<String>>? = null
    var legacy: List<List<String>>? = null
    var inserted = false
    var present = false
    val rolledBack = chatTransaction {
        inserted = chatTransaction {
            executeChat("INSERT OR REPLACE INTO general_index VALUES (?,CAST(? AS BLOB))", listOf(name, text))
        }
        present = queryChat("SELECT name FROM general_index WHERE name=?", listOf(name)) == listOf(listOf(name))
        observed = queryChat(sql, args)
        legacy = query(legacyChatSql(sql, args))
        false
    }
    check(inserted && present) { "书架 写入索引页 $inserted / $present" }
    fun verify(source: String, rows: List<List<String>>?) {
        val row = checkNotNull(rows?.singleOrNull()) { "书架 $source 索引页行数 ${rows?.size}" }
        check(row == expected) { "书架 $source 索引页不匹配列 ${expected.indices.filter { row.getOrNull(it) != expected[it] }}" }
    }
    verify("兼容", legacy)
    verify("绑定", observed)
    check(!rolledBack && queryChat(sql, args) == before) { "书架 嵌套事务回滚" }
}

private fun ArkVideoArchive.verifyPagedChat() {
    val key = HarmonyThreadId(first, "zh-page")
    val turns = List(HISTORY_PAGE / 2 + 1) { MobileChatTurn("问题 $it", answer = "原回答 $it") }
    check(saveChat(key, turns, firstTurn = 0, anchor = null)) { "书架 保存跨页对话" }
    val changed = turns.dropLast(1) + turns.last().copy(answer = "新回答")
    check(saveChat(key, changed, firstTurn = turns.lastIndex, anchor = null)) { "书架 更新跨页末轮" }
    check(chatTurns(key) == changed) { "书架 跨页顺序与前文" }
    val messages = conversationStore.searchMessages(key.conversationId, null)
    check(messages.size == changed.size * 2 && messages.last().jsonObject.getValue("content").jsonPrimitive.content == "新回答") {
        "书架 正文检索分页"
    }
    check(removeVideoChat(key) && chatTurns(key).isEmpty()) { "书架 删除跨页话题" }
}

private fun ArkVideoArchive.seedArchive() {
    deleteVideo(first)
    deleteVideo(second)
    openPart(first)
    verifyPagedChat()
    select(first, "zh", 1.5)
    select(first, "en", 9.0)
    select(first, "zh", 22.25)
    toggleFavorite(first)
    check(save(first, "zh", notes, "原文？", true)) { "书架 写入视频对话" }
    check(save(first, "en", englishNotes, "", false)) { "书架 英文标记" }
    check(save(first, "zh", noteMetadata(first, "zh").toString(), "", false)) { "书架 仅更新高亮" }
    check(cacheOverview(first, "zh", "r1", "旧概览")) { "书架 保存概览" }
    check(cacheOverview(first, "zh", "r2", "概览")) { "书架 替换概览" }
    check(saveTranslation(first, "zh", "en", "reading")) { "书架 保存译文" }
    saveChunk(first, "asr-chunk:$first:0", "片段")
    cacheTranscription(first, "成稿")
    check(readChunks(first).isEmpty()) { "书架 成稿清理分片" }
    saveChunk(first, "asr-chunk:$first:1", "其他配置")
    hideRecent(first)
    check(!writeChatAssets("""[{"key":"rollback","json":"[]"},{"key":"broken"}]""")) { "书架 拒绝无效对话" }
    check(error != null && readChatAsset("rollback") == null) { "书架 对话回滚" }
    check(writeChatAssets(chat)) { "书架 保存普通对话" }
    check(error == null) { "书架 重试清错" }
    check(removeChatAssets("""["temporary"]""")) { "书架 删除普通对话" }
    check(prepareChatTranscription(second, "第二节", "", "", "")) { "书架 转写建档" }
    saveChunk(second, "asr-chunk:$second:0", "待续")
    openPart(second)
    select(second, "zh", 17.0)
    val entries = buildJsonArray {
        add(analysisRow(first, "第一集索引"))
        add(analysisRow(second, "第二集索引"))
    }
    check(updateDerived(entries.toString(), "[]")) { "书架 保存分析索引" }
    touchDerived("index:$first", 32L)
    touchDerived("index:$first", 24L)
    check(error == null) { "书架 第二集进度" }
}

private fun ArkVideoArchive.checkIndependentData() {
    check(readDerived("index:$second") == JsonPrimitive("第二集索引").toString()) { "书架 第二集索引" }
    check(chatAssetKeys() == """["general"]""" && readChatAsset("general") == "[1]") { "书架 普通对话隔离" }
    check(readChunks(second) == listOf("待续")) { "书架 第二集分片" }
    check(openPart(second).savedTime("zh") == 17.0) { "书架 第二集恢复" }
    check(read(second, "zh") == null && readOverview(second, "zh", "r2") == null) { "书架 分集隔离" }
}

private fun ArkVideoArchive.restoreArchive() {
    val index = Json.decodeFromString<List<CacheMetadata>>(derivedMetadata())
    check(index.single { it.clipKey == first }.lastUsedAtMs == 32L) { "书架 恢复缓存访问时间" }
    check(readDerived("index:$first") == JsonPrimitive("第一集索引").toString()) { "书架 恢复分析索引" }
    val item = videos.single { it.clip == first }
    check(!item.recent && item.favorite && item.title == "两节课 📚" && item.author == "O'Connor") { "书架 收藏与最近" }
    check(item.hasOverview && item.conversationTrack == "zh" && item.preview == "原文？" && item.updated > 0) { "书架 对话预览" }
    val tracker = openPart(first)
    check(tracker.preferredTrack == "zh" && tracker.savedTime("zh") == 22.25 && tracker.savedTime("en") == 9.0) { "书架 分轨恢复" }
    check(noteMetadata(first, "zh")["turns"]?.jsonArray.isNullOrEmpty()) { "书架 标记行不保存对话正文" }
    check(Json.parseToJsonElement(checkNotNull(read(first, "zh"))) == Json.parseToJsonElement(notes) &&
        Json.parseToJsonElement(checkNotNull(read(first, "en"))) == Json.parseToJsonElement(englishNotes)) { "书架 标记与对话" }
    val chinese = videoChatRows().single()
    check(chinese.id == HarmonyThreadId(first, "zh") && chinese.updatedAtMs > 0) { "书架 排除仅含标记的轨道" }
    check(save(first, "en", notes, "英文会话", true)) { "书架 追加同视频会话" }
    check(videoChatRows().map { it.id.topic?.track }.toSet() == setOf("zh", "en")) { "书架 同视频多轨对话" }
    check(removeVideoChat(chinese.id) && videoChatRows().single().id.topic?.track == "en") { "书架 仅移除选中轨道的会话" }
    val retained = Json.parseToJsonElement(checkNotNull(read(first, "zh"))).jsonObject
    check(retained["marks"] == Json.parseToJsonElement(notes).jsonObject["marks"] &&
        retained.getValue("turns").jsonArray.isEmpty()) { "书架 删除会话保留高亮" }
    check(readOverview(first, "zh", "r2") == "概览" && readOverview(first, "zh", "r1") == null) { "书架 概览修订值" }
    check(readTranslation(first, "zh", "en") == "reading") { "书架 译文恢复" }
    check(readTranscription(first) == "成稿" && readChunks(first) == listOf("其他配置")) { "书架 成稿与分片" }
    checkIndependentData()
    check(error == null) { "书架 读取存档" }
}

private fun ArkVideoArchive.deliverLateWrites() {
    check(!updateDerived("[${analysisRow(first, "迟到")}]", """["index:$second"]""")) { "书架 迟到索引与连带淘汰" }
    select(first, "zh", 36.0)
    check(!save(first, "zh", notes, "迟到", true)) { "书架 迟到对话" }
    check(!cacheOverview(first, "zh", "r2", "迟到")) { "书架 迟到概览" }
    check(!saveTranslation(first, "zh", "en", "late")) { "书架 迟到译文" }
    cacheTranscription(first, "迟到")
    saveChunk(first, "asr-chunk:$first:1", "迟到")
    check(error == null) { "书架 迟到任务" }
}

private fun ArkVideoArchive.verifyDeletion() {
    check(readDerived("index:$first") == null) { "书架 删除分析索引" }
    check(videos.single().clip == second) { "书架 删除视频" }
    check(read(first, "zh") == null && readOverview(first, "zh", "r2") == null) { "书架 删除标记与概览" }
    check(readTranslation(first, "zh", "en") == null && readTranscription(first) == null && readChunks(first).isEmpty()) { "书架 删除译文与转写资产" }
    checkIndependentData()
    check(error == null) { "书架 删除提交" }
}

@OptIn(ExperimentalNativeApi::class)
@CName("ReplayArchive")
fun replayArchive(directory: String, bundle: String, phase: String): String {
    var stage = "open"
    return try {
        ArkDatabase(directory, bundle, "archive-replay.db").use { db ->
            stage = "schema"
            val archive = ArkVideoArchive(db)
            stage = phase
            when (phase) {
                "seed" -> {
                    db.verifyChatBindings()
                    archive.seedArchive()
                    "ok seed"
                }
                "delete" -> {
                    archive.restoreArchive()
                    stage = "late"
                    archive.deleteVideo(first)
                    archive.deliverLateWrites()
                    archive.verifyDeletion()
                    val reopened = ArkVideoArchive(db)
                    reopened.openPart(first)
                    check(reopened.updateDerived("[${analysisRow(first, "重建")}]", "[]")) { "书架 重建索引" }
                    check(!archive.updateDerived("[]", """["index:$first"]""")) { "书架 删除者迟到淘汰" }
                    reopened.deleteVideo(first)
                    "ok delete"
                }
                "verify" -> {
                    archive.verifyDeletion()
                    stage = "revisit"
                    val tracker = archive.openPart(first)
                    check(tracker.preferredTrack == null) { "书架 清除分轨位置" }
                    val other = ArkVideoArchive(db)
                    other.deleteVideo(first)
                    other.openPart(first)
                    other.saveChunk(first, "asr-chunk:$first:1", "新会话")
                    check(other.updateDerived("[${analysisRow(first, "新会话")}]", "[]")) { "书架 新会话索引" }
                    archive.deliverLateWrites()
                    check(!archive.updateDerived("[]", """["index:$first"]""")) { "书架 旧会话淘汰" }
                    check(other.readDerived("index:$first") == JsonPrimitive("新会话").toString()) { "书架 索引隔离" }
                    check(other.updateDerived("[]", """["index:$first"]""") && other.readDerived("index:$first") == null) {
                        "书架 按键淘汰"
                    }
                    archive.removeChunk("asr-chunk:$first:1")
                    check(other.readChunks(first) == listOf("新会话")) { "书架 分片隔离" }
                    check(other.read(first, "zh") == null && other.openPart(first).preferredTrack == null) { "书架 防止旧任务覆盖" }
                    other.deleteVideo(first)
                    other.deleteVideo(second)
                    check(other.removeChatAssets("""["general"]""")) { "书架 清理对话" }
                    check(other.videos.isEmpty() && other.chatAssetKeys() == "[]" && other.error == null) { "书架 清理样本" }
                    "ok verify"
                }
                else -> error("archive phase")
            }
        }
    } catch (failure: Throwable) {
        val reason = failure.message?.takeIf { it.startsWith("ArkData ") || it.startsWith("书架 ") }
        "$stage ${reason ?: failure::class.simpleName}"
    }
}
