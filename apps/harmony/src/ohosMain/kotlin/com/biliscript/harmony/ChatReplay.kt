package com.biliscript.harmony

import com.biliscript.mobile.chat.CHAT_IMAGE_MAX_BYTES
import com.biliscript.mobile.chat.ChatComposerDraft
import com.biliscript.mobile.chat.MobileChatTurn
import com.biliscript.mobile.core.ReadingInput
import com.biliscript.mobile.core.decodeReadingInput
import com.biliscript.mobile.reader.buildSubtitleQuoteDraft
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.jetbrains.skia.EncodedImageFormat
import org.jetbrains.skia.Surface
import org.jetbrains.skia.impl.use

internal class ChatReplayFailure(stage: String) : IllegalStateException(stage)

private fun verifyChatStep(stage: String, valid: Boolean) {
    if (!valid) throw ChatReplayFailure(stage)
}

private const val CHAT_ORIGIN = "https://chat.replay.test"
private const val CHAT_ENDPOINT = "http://127.0.0.1:19282"
internal val chatReplayRoutes = mapOf(
    CHAT_ORIGIN to CHAT_ENDPOINT,
    "https://b23.tv/" to "$CHAT_ENDPOINT/short/",
    "https://api.bilibili.com/" to "$CHAT_ENDPOINT/",
    "https://aisubtitle.hdslb.com/" to "$CHAT_ENDPOINT/"
)

internal fun seedHarmonyChatModel(store: HarmonyModelStore) {
    store.clearAllProviders()
    check(store.saveProvider(HarmonyProviderInput(
        id = "replay-chat", name = "回放平台", presetId = "custom",
        baseUrl = "$CHAT_ORIGIN/v1", protocol = "openai",
        models = listOf("fixture-model", "fixture-second"),
        activeModel = "fixture-model", enabled = true, requiresKey = false
    )))
    store.setCostGuard(true)
}

internal suspend fun CoroutineScope.seedHarmonyChatWindow(chat: HarmonyChat, worker: String) {
    chat.newGeneral().join()
    val thread = checkNotNull(chat.general.value)
    thread.draft.value = attachmentSample(worker, "窗口提问")
    launch {
        thread.stream.state.first { it?.partialText == "窗口首块" }
        thread.draft.value = ChatComposerDraft("窗口草稿")
    }
}

private fun replayPage(): ReaderPage {
    val track = VideoTrack("zh", "中文", chinese)
    val video = PublicVideo(
        sampleClip, "AI 与幻觉的讨论", "BiliScript",
        "https://www.bilibili.com/video/" + sampleClip.split('|')[1], "", 1,
        emptyList(), listOf(track, VideoTrack("en", "英文", english)), duration = chinese.last().endTime()
    )
    return ReaderPage(video, track, 0, emptySet())
}

private suspend fun HarmonyChatThread.expectFirstDelta(expected: String): String = withTimeout(20000) {
    val id = checkNotNull(state.value.requestId)
    val frame = stream.state.first { it?.partialText == expected }
    check(frame?.requestId == id && frame.conversationId == this@expectFirstDelta.id.conversationId)
    id
}

private suspend fun seedArticle(chat: HarmonyChat, ordinary: HarmonyChatThread) {
    val input = decodeReadingInput(
        """{"kind":"article","article":{"kind":"opus","id":"42","url":"https://www.bilibili.com/opus/42","prompt":"图文样本正文与最新评论勘误"}}"""
    ) as ReadingInput.Article
    val article = input.article
    ordinary.draft.value = ChatComposerDraft("保留草稿")
    chat.openArticle(article, "图文草稿").join()
    val thread = checkNotNull(chat.general.value)
    check(thread !== ordinary && thread.session.reply == null && thread.state.value.turns.isEmpty())
    check(thread.draft.value.attachments.single() == article.attachment)
    check(thread.draft.value.text == "图文草稿" && chat.entries.value.single().id == ordinary.id.entryId)
    thread.draft.value = thread.draft.value.copy(text = "article-request")
    chat.submit(thread, null, 0, thread.draft.value).join()
    thread.session.awaitReply()
    check(!thread.draft.value.hasPayload && thread.state.value.turns.single().answer == "图文完成")
    check(chat.entries.value.size == 2 && thread.id.conversationId == ordinary.id.conversationId)
    chat.openGeneral(ordinary.id.entryId).join()
    check(chat.general.value?.draft?.value == ChatComposerDraft("保留草稿"))
    chat.openGeneral(thread.id.entryId).join()
    check(chat.general.value === thread)
}

private suspend fun verifyArticle(chat: HarmonyChat, archive: ArkVideoArchive) {
    val saved = archive.conversationStore.generalTopics().single { it.preview == "图文完成" }.entry()
    chat.openGeneral().join()
    check(chat.general.value?.id?.entryId == saved.id && saved.messageCount == 2)
    chat.openGeneral(saved.id).join()
    val thread = checkNotNull(chat.general.value)
    val stored = thread.state.value.turns.single()
    check(stored.answer == "图文完成" && stored.attachments.single().text == "图文样本正文与最新评论勘误")
    chat.retry(thread, null, 0, "article-retry").join()
    thread.session.awaitReply()
    check(thread.state.value.turns.single().answer == "图文重试完成")
    thread.draft.value = ChatComposerDraft("article-follow https://b23.tv/compare")
    chat.submit(thread, null, 0, thread.draft.value).join()
    thread.session.awaitReply()
    val turns = archive.chatTurns(thread.id)
    check(turns.size == 2 && turns.first().attachments == stored.attachments)
    check(turns.last().answer == "图文追问完成" && turns.last().attachments.isEmpty())
    chat.deleteGeneral(thread.id.entryId).join()
    check(archive.chatTurns(thread.id).isEmpty())
    check(chat.general.value?.state?.value?.turns?.single()?.answer == "普通完成")
}

private suspend fun verifyCompressionGuard(chat: HarmonyChat) = coroutineScope {
    val turns = listOf(
        MobileChatTurn("第一问", answer = "此前对话内容".repeat(160)),
        MobileChatTurn("第二问", answer = "第二答"),
        MobileChatTurn("第三问", answer = "第三答")
    )
    val thread = HarmonyChatThread(HarmonyThreadId(sampleClip, "en"), this, turns)
    val compression = chat.compaction(thread, thread.state.value)
    check(compression.available() && thread.state.value.cost == null)
    compression.onCompact()
    val prompt = withTimeout(20000) { thread.state.first { it.cost != null }.cost }
    checkNotNull(prompt).answer.complete(false)
    thread.compactJob?.join()
    val state = thread.state.value
    check(state.cost == null && !state.compacting && state.error == null && state.turns == turns)
    thread.release()
}

private suspend fun seedChat(chat: HarmonyChat, archive: ArkVideoArchive, store: HarmonyModelStore): String {
    seedHarmonyChatModel(store)
    verifyCompressionGuard(chat)
    val page = replayPage()
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    val video = chat.video(page)
    val other = chat.video(page.copy(track = page.clip.choices.last()))
    val quote = checkNotNull(buildSubtitleQuoteDraft(sampleClip, listOf(0, 1), chinese) { it.endTime() })
    chat.quote(page, quote).join()
    chat.draftQuestion(page, "video-request").join()
    check(video.draft.value.quote?.text == quote.text)
    other.draft.value = ChatComposerDraft("英文草稿")
    chat.submit(video, page, 0, video.draft.value).join()
    val first = video.expectFirstDelta("视频首块")
    check(video.draft.value.text.isEmpty())
    video.draft.value = ChatComposerDraft(" /new ")
    chat.submit(video, page, 0, video.draft.value).join()
    check(!video.draft.value.hasPayload)
    video.draft.value = ChatComposerDraft("中文草稿")
    val parallel = chat.video(page)
    val topic = checkNotNull(parallel.id.topic)
    check(topic.track == "zh" && topic.storageTrack != topic.track)
    chat.ask(page, 1, "parallel-video 绿松石 Vega1942").join()
    parallel.session.awaitReply()
    verifyChatStep("parallel-generate", parallel.state.value.error == null)
    verifyChatStep("parallel-save", archive.chatTurns(parallel.id).singleOrNull()?.answer == "独立回答")
    verifyChatStep("parallel-first", video.state.value.requestId == first)
    verifyChatStep("parallel-history", chat.videoRows().map { it.id }.toSet() == setOf(video.id, parallel.id))
    parallel.draft.value = ChatComposerDraft("独立草稿")
    chat.openGeneral().join()
    val ordinary = chat.general.value ?: throw ChatReplayFailure("general-open")
    ordinary.draft.value = ChatComposerDraft("ordinary-request 之前 Vega1942 蓝色原稿 Sapphire517")
    chat.submit(ordinary, null, 0, ordinary.draft.value).join()
    ordinary.session.awaitReply()
    verifyChatStep("general-generate", ordinary.state.value.error == null)
    verifyChatStep("general-answer", ordinary.state.value.turns.singleOrNull()?.answer == "普通完成")
    chat.ask(page, 0, "parallel-follow 之前 Sapphire517").join()
    parallel.session.awaitReply()
    verifyChatStep("parallel-follow", archive.chatTurns(parallel.id).lastOrNull()?.answer == "独立追问完成")
    chat.selectVideo(checkNotNull(video.id.topic))
    check(chat.video(page) === video && video.state.value.requestId == first)
    check(video.stream.state.value?.partialText == "视频首块")
    chat.selectVideo(topic)
    check(chat.video(page) === parallel && parallel.draft.value.text == "独立草稿")
    chat.selectVideo(checkNotNull(video.id.topic))
    check(video.draft.value.text == "中文草稿" && other.draft.value.text == "英文草稿" && other.state.value.turns.isEmpty())
    check(archive.save(sampleClip, "zh", """{"turns":[],"marks":[9]}""", "", false))
    chat.stop(video).join()
    video.session.awaitReply()
    val stopped = video.state.value.turns.single()
    check(stopped.stopped && stopped.answer == "视频首块" && video.state.value.error == null)
    check(store.selectModel("replay-chat", "fixture-second"))
    chat.retry(video, page, 0).join()
    val second = checkNotNull(video.state.value.requestId)
    check(first != second)
    video.session.awaitReply()
    val regenerated = video.state.value.turns.single()
    check(!regenerated.stopped && regenerated.answer == "视频完成" && regenerated.quote == stopped.quote)
    check(video.draft.value.text == "中文草稿")
    chat.ask(page, 1, "follow-request").join()
    video.session.awaitReply()
    val stored = archive.chatTurns(video.id)
    check(stored.size == 2 && stored.last().answer == "追问完成")
    check(stored.last().seconds == chinese[1].from && video.draft.value.text == "中文草稿")
    val record = Json.parseToJsonElement(checkNotNull(archive.read(sampleClip, "zh"))).jsonObject
    check(record["marks"]?.jsonArray?.single()?.jsonPrimitive?.int == 9)
    check(archive.chatTurns(parallel.id).size == 2)
    ordinary.draft.value = ChatComposerDraft(" /NEW ")
    chat.submit(ordinary, null, 0, ordinary.draft.value).join()
    val obsolete = checkNotNull(chat.general.value)
    check(obsolete !== ordinary && !ordinary.draft.value.hasPayload)
    obsolete.draft.value = ChatComposerDraft("空白页草稿")
    chat.openGeneral(ordinary.id.entryId).join()
    check(chat.general.value === ordinary && !ordinary.draft.value.hasPayload)
    chat.newGeneral().join()
    check(chat.general.value === obsolete && obsolete.draft.value.text == "空白页草稿")
    check(obsolete.state.value.turns.isEmpty() && chat.entries.value.single().id == ordinary.id.entryId)
    check(archive.conversationStore.generalTopics().single().segment == ordinary.id.segmentId)
    val draft = ChatComposerDraft("delete-request")
    obsolete.draft.value = draft
    chat.submit(obsolete, null, 0, draft).join()
    obsolete.expectFirstDelta("删除首块")
    obsolete.draft.value = ChatComposerDraft("等回复完成后再提问")
    val pending = chat.followUps(obsolete)
    pending.submit(false)
    check(pending.items.single().draft.text == "等回复完成后再提问" && !obsolete.draft.value.hasPayload)
    chat.newGeneral().join()
    val otherGeneral = checkNotNull(chat.general.value)
    check(otherGeneral !== obsolete && pending.items.single().paused)
    chat.submit(otherGeneral, null, 0, ChatComposerDraft("parallel-general")).join()
    otherGeneral.session.awaitReply()
    check(archive.chatTurns(otherGeneral.id).single().answer == "并行普通完成")
    chat.openGeneral(obsolete.id.entryId).join()
    check(chat.general.value === obsolete && obsolete.state.value.requestId != null)
    chat.openGeneral(ordinary.id.entryId).join()
    check(chat.general.value === ordinary && chat.historyError.value == null && chat.followUps(ordinary).items.isEmpty())
    chat.deleteGeneral(otherGeneral.id.entryId).join()
    chat.deleteGeneral(obsolete.id.entryId).join()
    check(!obsolete.session.available && archive.chatTurns(obsolete.id).isEmpty() && chat.general.value === ordinary)
    check(archive.conversationStore.generalTopics().single().entry().id == ordinary.id.entryId)
    seedArticle(chat, ordinary)
    return "ok seed first=$first retry=$second stopped=1 completed=7 video_messages=4 general_messages=2 article_messages=2"
}

private suspend fun attachmentSample(worker: String, question: String): ChatComposerDraft {
    val jpeg = Surface.makeRasterN32Premul(8, 8).use { surface ->
        surface.canvas.clear(0xff73a4d8.toInt())
        surface.makeImageSnapshot().use { image ->
            checkNotNull(image.encodeToData(EncodedImageFormat.JPEG, 85)).use { it.bytes }
        }
    }
    val draft = readHarmonyAttachment(worker, ChatComposerDraft(question), true, "图片.jpg", jpeg)
    return readHarmonyAttachment(worker, draft, false, "说明.txt", "附件回放文本".encodeToByteArray())
}

private suspend fun verifyAttachments(
    worker: String, chat: HarmonyChat, archive: ArkVideoArchive, page: ReaderPage
) {
    val mixed = attachmentSample(worker, " attachment-general ")
    check(harmonyImageDecoder(mixed.images.single().dataUrl, 256)?.width == 8)
    check(harmonyImageDecoder(mixed.images.single().dataUrl, 4)?.width == 4)
    check(mixed.attachments.single().text == "附件回放文本")
    chat.newGeneral().join()
    val ordinary = checkNotNull(chat.general.value)
    ordinary.draft.value = mixed
    val limits = chat.attachmentLimits()
    check(runCatching {
        readHarmonyAttachment(worker, mixed, false, "超限.txt", ByteArray(limits.maxBytes + 1))
    }.exceptionOrNull() is AttachmentError)
    check(runCatching {
        readHarmonyAttachment(worker, mixed, true, "超限.jpg", ByteArray(CHAT_IMAGE_MAX_BYTES + 1))
    }.exceptionOrNull() is AttachmentError)
    check(runCatching {
        readHarmonyAttachment(worker, mixed, false, "无效.txt", byteArrayOf(-1))
    }.exceptionOrNull() is AttachmentError)
    val video = chat.video(page)
    check(!video.draft.value.hasPayload && ordinary.draft.value == mixed)
    chat.submit(ordinary, null, 0, mixed).join()
    ordinary.session.awaitReply()
    check(ordinary.state.value.error != null && ordinary.draft.value == mixed)
    chat.retry(ordinary, null, 0).join()
    ordinary.session.awaitReply()
    val restored = archive.chatTurns(ordinary.id).single()
    check(ordinary.state.value.error == null && restored.answer == "附件重试完成" && !ordinary.draft.value.hasPayload)
    check(restored.images == mixed.images && restored.attachments == mixed.attachments)
    video.draft.value = mixed.copy(text = "attachment-video")
    chat.submit(video, page, 0, video.draft.value).join()
    video.session.awaitReply()
    val saved = archive.chatTurns(video.id).single()
    check(saved.answer == "视频附件完成" && saved.images == mixed.images && saved.attachments == mixed.attachments)
    chat.deleteGeneral(ordinary.id.entryId).join()
}

private suspend fun verifyChat(worker: String, chat: HarmonyChat, archive: ArkVideoArchive): String {
    val page = replayPage()
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    val video = chat.video(page)
    val restored = video.state.value.turns
    check(restored.size == 2 && restored.first().quote?.text?.contains(chinese.first().content) == true)
    check(restored.first().answer == "视频完成" && restored.last().answer == "追问完成")
    val parallel = archive.videoChatRows().single { it.id != video.id }.id
    verifyChatStep("video-search", archive.conversationStore.searchMessages(parallel.conversationId, null)
        .lastOrNull()?.jsonObject?.get("content")?.jsonPrimitive?.content == "独立追问完成")
    chat.selectVideo(checkNotNull(parallel.topic))
    check(chat.video(page).state.value.turns.last().answer == "独立追问完成")
    check(chat.deleteVideoConversation(parallel))
    verifyChatStep("video-delete", archive.conversationStore.searchMessages(parallel.conversationId, null).isEmpty())
    check(chat.video(page) === video && archive.videoChatRows().single().id == video.id)
    check(Json.parseToJsonElement(checkNotNull(archive.read(sampleClip, "zh"))).jsonObject
        .getValue("marks").jsonArray.single().jsonPrimitive.int == 9)
    verifyArticle(chat, archive)
    chat.openGeneral(archive.conversationStore.generalTopics().single().entry().id).join()
    val ordinary = checkNotNull(chat.general.value)
    check(ordinary.state.value.turns.single().answer == "普通完成")
    chat.ask(page, 0, "reopen-request").join()
    video.expectFirstDelta("重开首块")
    archive.deleteVideo(sampleClip)
    check(archive.error == null)
    chat.forgetVideo(sampleClip)
    checkNotNull(archive.visit(sampleClip, page.clip.title, page.clip.author, page.clip.url, ""))
    video.session.awaitReply()
    check(!video.session.available && archive.read(sampleClip, "zh") == null)
    check(chat.video(page).state.value.turns.isEmpty())
    check(archive.chatTurns(ordinary.id).single().answer == "普通完成")
    chat.deleteGeneral(ordinary.id.entryId).join()
    check(archive.conversationStore.generalTopics().isEmpty() && archive.chatTurns(ordinary.id).isEmpty())
    verifyAttachments(worker, chat, archive, page)
    archive.deleteVideo(sampleClip)
    return "ok verify video_messages=4 general_messages=2 article_messages=4 isolated=1 deleted=1"
}

internal suspend fun replayHarmonyChat(worker: String, directory: String, bundle: String, phase: String): String =
    coroutineScope {
        ArkDatabase(directory, bundle, "chat-replay.db").use { db ->
            val store = HarmonyModelStore(db, assetPrefix = "replay.chat")
            val archive = ArkVideoArchive(db)
            if (phase == "seed") {
                archive.deleteVideo(sampleClip)
                check(archive.removeChatAssets(archive.chatAssetKeys()))
            }
            HarmonyChat(this, archive, store, { worker }, replay = true).use { chat ->
                when (phase) {
                    "seed" -> seedChat(chat, archive, store)
                    "verify" -> verifyChat(worker, chat, archive)
                    else -> error("chat phase")
                }
            }
        }
    }
