package com.biliscript.reader

import com.biliscript.mobile.settings.TransferStep
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CredentialTransferTest {
    private val oldKey = UUID.randomUUID().toString()
    private val key = UUID.randomUUID().toString()
    private val speech = UUID.randomUUID().toString()
    private val search = UUID.randomUUID().toString()
    private val old = ChatModel("https://local.example/v1", "text", oldKey)
    private val empty = SavedModels(emptyList(), -1)
    private val saved = ConfigurationSnapshot(SavedModels(listOf(old), 0), empty, empty)
    private val expiry get() = System.currentTimeMillis() + 600_000L
    private val text = """{"entries":[
        {"kind":"ai","id":"ios-model","name":"模型","baseUrl":"https://new.example/v1","presetId":"custom",
          "enabled":true,"protocol":"openai","requiresKey":true,"apiKey":"$key","models":["text"]},
        {"kind":"asr","id":"ios-model","name":"转写","baseUrl":"https://voice.example/v1","presetId":"custom",
          "enabled":true,"type":"openai-transcriptions","model":"whisper-1","supportsTimestamps":true,"apiKey":"$speech"},
        {"kind":"translation","apiKey":"${UUID.randomUUID()}"},
        {"kind":"search","id":"search","name":"搜索","baseUrl":"https://api.exa.ai","presetId":"exa",
          "enabled":true,"type":"exa","apiKey":"$search"}
    ]}"""

    private fun worker(block: suspend CoreReader.() -> Unit) = runBlocking {
        withConfigurationWorker({ asset("biliscript-core.js") }, ::installPlatform, block)
    }

    @Test fun onlyConfirmedSelectionsFromSupportedCategoriesReachTheDevice() = worker {
        val preview = previewCredentials(saved, text, expiry)
        val review = preview.review
        assertEquals("已跳过本机不支持的 1 项凭据。", review.skippedNotice)
        assertEquals(listOf(0, 1, 3), review.entries.map { it.index })
        assertEquals(listOf("conflict", "add", "add"), review.entries.map { it.status })
        assertEquals(old.baseUrl, review.entries.first().previousBaseUrl)
        assertFalse(review.entries.toString().contains(key))
        assertFalse(review.entries.toString().contains(oldKey))
        review.setSelected(review.entries[1], false)
        review.setSelected(review.entries.first(), true)
        assertEquals(setOf(3), review.selected)
        review.resolveReplacement(true)
        review.confirm()
        val approval = review.awaitConfirmation()
        val next = confirmCredentials(saved, preview, approval)
        assertTrue(next.transcription.isEmpty())
        assertEquals(key, next.chat.single().replacementKey)
        assertEquals("https://new.example/v1", next.chat.single().endpoint)
        assertEquals(search, next.search.single().replacementKey)
        assertFalse(next.search.single().enabled)
        assertNull(next.selectedChat)
        assertTrue(runCatching { confirmCredentials(saved, preview, approval) }.isFailure)
    }

    @Test fun matchingAccountIsKeptAndAnIdenticalIdInAnotherFamilyCanBeAdded() = worker {
        val source = text.replace(key, oldKey).replace("new.example", "local.example")
        val preview = previewCredentials(saved, source, expiry)
        assertEquals("keep", preview.review.entries.first().status)
        assertEquals("已跳过本机不支持的 1 项凭据。", preview.review.skippedNotice)
        val next = confirmCredentials(saved, preview, TransferStep.Review.Confirmation(setOf(1), emptySet()))
        assertTrue(next.chat.isEmpty())
        assertTrue(next.search.isEmpty())
        assertEquals(speech, next.transcription.single().replacementKey)
        assertEquals(-1, next.transcription.single().position)
    }

    @Test fun unsupportedOnlyTransferHasNoSelectionAndCannotSaveHiddenEntries() = worker {
        val preview = previewCredentials(saved, """{"entries":[{"kind":"translation","apiKey":"$key"}]}""", expiry)
        assertTrue(preview.review.entries.isEmpty())
        assertTrue(preview.review.selected.isEmpty())
        assertEquals("已跳过本机不支持的 1 项凭据。", preview.review.skippedNotice)
        val approval = TransferStep.Review.Confirmation(setOf(0), emptySet())
        assertTrue(runCatching { confirmCredentials(saved, preview, approval) }.isFailure)
        cancelCredentials(preview)
    }

    @Test fun canceledExpiredOrUnapprovedReplacementsAreRejectedByTheWorker() = worker {
        assertTrue(runCatching { previewCredentials(saved, text, 1L) }.isFailure)
        val preview = previewCredentials(saved, text, expiry)
        cancelCredentials(preview)
        val replace = TransferStep.Review.Confirmation(setOf(0), setOf(0))
        assertTrue(runCatching { confirmCredentials(saved, preview, replace) }.isFailure)
        val second = previewCredentials(saved, text, expiry)
        val missing = TransferStep.Review.Confirmation(setOf(0), emptySet())
        assertTrue(runCatching { confirmCredentials(saved, second, missing) }.isFailure)
    }

    @Test fun invalidMetadataAndHiddenCategoriesCannotReachTheReviewOrStorage() = worker {
        assertTrue(runCatching { previewCredentials(saved, text.replace("模型", speech), expiry) }.isFailure)
        assertTrue(runCatching { previewCredentials(saved, text.replace("https://new", "http://new"), expiry) }.isFailure)
        val preview = previewCredentials(saved, text, expiry)
        val hidden = TransferStep.Review.Confirmation(setOf(2), emptySet())
        assertTrue(runCatching { confirmCredentials(saved, preview, hidden) }.isFailure)
        cancelCredentials(preview)
    }

    @Test fun translationOnlyPresetsCannotBeReclassifiedAsChatByTheSender() = worker {
        val source = text.replaceFirst("\"presetId\":\"custom\"", "\"presetId\":\"chrome-builtin-translator\"")
        val preview = previewCredentials(saved, source, expiry)
        assertEquals(listOf("asr", "search"), preview.review.entries.map { it.kind })
        assertEquals("已跳过本机不支持的 2 项凭据。", preview.review.skippedNotice)
        preview.review.confirm()
        val next = confirmCredentials(saved, preview, preview.review.awaitConfirmation())
        assertTrue(next.chat.isEmpty())
        assertEquals(speech, next.transcription.single().replacementKey)
        assertEquals(search, next.search.single().replacementKey)
    }
}
