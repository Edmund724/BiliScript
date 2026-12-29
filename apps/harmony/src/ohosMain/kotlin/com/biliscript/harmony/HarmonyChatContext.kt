package com.biliscript.harmony

import kotlinx.serialization.json.*

internal fun ReaderPage.toAiContext(): JsonObject = buildJsonObject {
    put("clipKey", clip.clipKey)
    put("site", "bilibili")
    put("isVideoContext", true)
    put("bvid", clip.bvid)
    put("cid", clip.cid)
    clip.aid?.let { put("aid", it) }
    clip.authorMid?.let { put("authorMid", it) }
    put("title", clip.title)
    put("author", clip.author)
    put("description", clip.description)
    put("url", clip.url)
    put("pageIndex", clip.pageIndex)
    put("pageCount", clip.pages.size)
    put("videoDuration", clip.duration)
    put("selectedSubtitleId", track.id)
    put("selectedSubtitleLang", track.language)
    put("timestampsReliable", track.timestampsReliable)
    putJsonArray("subtitleBody") {
        track.cues.forEachIndexed { index, cue ->
            addJsonObject {
                put("from", cue.from)
                put("to", cue.endTime(track.cues.getOrNull(index + 1)))
                put("content", cue.content)
            }
        }
    }
}
