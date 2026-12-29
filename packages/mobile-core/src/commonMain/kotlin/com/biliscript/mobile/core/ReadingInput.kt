package com.biliscript.mobile.core

import com.biliscript.mobile.chat.ChatTextAttachment
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

internal sealed interface ReadingInput {
    data class Video(val input: String) : ReadingInput
    data class Article(val article: MobileArticle) : ReadingInput
}

internal data class MobileArticle(
    val kind: String,
    val id: String,
    val url: String,
    val title: String,
    val author: String,
    val text: String,
    val images: List<String>,
    val comments: List<String>,
    val commentsError: String?,
    val attachment: ChatTextAttachment
)

private fun JsonObject.commentText(): String? {
    val message = optNonBlankString("message") ?: return null
    return buildString {
        when {
            optBooleanOrFalse("pinned") -> append("置顶 · ")
            optRawString("source") == "latest" -> append("最新 · ")
        }
        optNonBlankString("uname")?.let { append(it).append("　") }
        append(message)
        (get("subReplies") as? JsonArray)?.forEach {
            val reply = it as? JsonObject ?: return@forEach
            val body = reply.optNonBlankString("message") ?: return@forEach
            append("\n    ")
            append(if (reply.optBooleanOrFalse("isAuthor")) "作者" else reply.optNonBlankString("uname") ?: "回复")
            append("　").append(body)
        }
    }
}

internal fun decodeReadingInput(raw: String): ReadingInput {
    fun invalid(): Nothing = error("无法识别阅读内容，请检查 B 站链接后重试。")
    val result = parseJsonObjectOrNull(raw) ?: invalid()
    val item = when (result.optRawString("kind")) {
        "video" -> return ReadingInput.Video(result.optNonBlankString("input") ?: invalid())
        "article" -> result["article"] as? JsonObject ?: invalid()
        else -> invalid()
    }
    val kind = item.optRawString("kind")?.takeIf { it == "opus" || it == "column" } ?: invalid()
    val id = item.optNonBlankString("id") ?: invalid()
    val prompt = item.optNonBlankString("prompt") ?: invalid()
    val label = if (kind == "column") "专栏" else "动态"
    return ReadingInput.Article(MobileArticle(
        kind = kind,
        id = id,
        url = item.optNonBlankString("url") ?: invalid(),
        title = item.optNonBlankString("title") ?: label,
        author = item.optRawString("author").orEmpty(),
        text = item.optRawString("text").orEmpty(),
        images = (item["images"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
        comments = (item["comments"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.commentText() },
        commentsError = item.optNonBlankString("commentsError"),
        attachment = ChatTextAttachment(
            id = "txt_${kind}_$id",
            name = "$label-$id.txt",
            mime = "text/plain",
            sizeBytes = prompt.encodeToByteArray().size.toLong(),
            text = prompt
        )
    ))
}
