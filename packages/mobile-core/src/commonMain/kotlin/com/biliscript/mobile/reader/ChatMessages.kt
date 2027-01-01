package com.biliscript.mobile.reader

import kotlinx.serialization.json.*

internal fun JsonObject.field(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull.orEmpty()

// 字幕笔记和鸿蒙回合只在宿主边界使用 turns。消息表内每条追问、工具调用、回答各占一行。
internal object ChatMessages {
    private val questionFields = setOf("quote", "images", "attachments", "at", "createdAt", "segmentId", "segmentLabel")
    private val parts = setOf("question", "answer", "toolMessages", "followUps", "summaryAnchor") + questionFields

    fun encode(turns: JsonArray) = buildJsonArray {
        for (item in turns) {
            val turn = item.jsonObject
            val question = turn.getValue("question").jsonPrimitive
            val answer = turn.getValue("answer").jsonPrimitive
            require(question.isString && answer.isString)
            addJsonObject {
                put("role", "user")
                put("content", question)
                for (key in questionFields) turn[key]?.let { put(key, it) }
                turn["stopped"]?.let { put("stopped", it) }
            }
            for (tool in turn["toolMessages"]?.jsonArray.orEmpty()) {
                val message = tool.jsonObject
                require(message.field("role") in setOf("user", "assistant", "tool"))
                add(JsonObject(message + ("part" to JsonPrimitive("tool"))))
            }
            for (text in turn["followUps"]?.jsonArray.orEmpty()) {
                addJsonObject {
                    put("role", "user")
                    put("content", text)
                    put("part", "followUp")
                }
            }
            addJsonObject {
                put("role", "assistant")
                put("content", answer)
                for ((key, value) in turn) if (key !in parts) put(key, value)
            }
        }
    }

    fun decode(messages: JsonArray, anchor: JsonObject? = null) = buildJsonArray {
        var index = 0
        while (index < messages.size) {
            val first = index == 0
            val user = messages[index++].jsonObject
            check(user.field("role") == "user")
            val tools = mutableListOf<JsonElement>()
            val followUps = mutableListOf<JsonElement>()
            while (index < messages.size) {
                val part = messages[index].jsonObject
                when (part.field("part")) {
                    "tool" -> tools.add(JsonObject(part - "part"))
                    "followUp" -> followUps.add(part.getValue("content"))
                    else -> break
                }
                index++
            }
            val reply = messages[index++].jsonObject
            check(reply.field("role") == "assistant")
            addJsonObject {
                put("question", user.getValue("content"))
                for (key in questionFields) user[key]?.let { put(key, it) }
                put("answer", reply.getValue("content"))
                for ((key, value) in reply) if (key != "role" && key != "content") put(key, value)
                if (tools.isNotEmpty()) put("toolMessages", JsonArray(tools))
                if (followUps.isNotEmpty()) put("followUps", JsonArray(followUps))
                if (first && anchor != null) put("summaryAnchor", anchor)
            }
        }
    }
}
