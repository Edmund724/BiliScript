package com.biliscript.mobile.core

import com.biliscript.mobile.me.PersonalFolderItem
import com.biliscript.mobile.me.PersonalLibraryItem
import com.biliscript.mobile.me.WatchHistoryCursor
import com.biliscript.mobile.me.parsePersonalFolders
import com.biliscript.mobile.me.parsePersonalLibraryPage
import com.biliscript.mobile.me.parseWatchHistoryPage
import com.biliscript.mobile.reader.mergedDanmaku
import com.biliscript.mobile.richmedia.RichMediaThemeSnapshot
import com.biliscript.mobile.richmedia.encodeRichMediaPayload
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private fun verifyLibrary(): String {
    val folders = parsePersonalFolders("""
        {"folders":[null,{"id":"1"},{"title":"无编号"},
          {"id":42,"title":" 合集 ","kind":"collected_season","mediaCount":-1}]}
    """)
    check(folders.single() == PersonalFolderItem("42", "合集", 0, "collected_season", "42"))

    val library = parsePersonalLibraryPage("""
        {"page":0,"hasMore":true,"totalCount":"?","items":[{},null,
          {"bvid":" BV1aA1111111 ","author":" 作者 ","durationSec":72,"sourceLabel":"收藏"},
          {"aid":"9007199254740993","durationSec":-3}]}
    """)
    check(library.page == 1 && library.hasMore && library.totalCount == 2)
    check(library.items == listOf(
        PersonalLibraryItem("BV1aA1111111", 0, "BV1aA1111111", "作者", 72,
            input = "https://www.bilibili.com/video/BV1aA1111111", extraMeta = "收藏"),
        PersonalLibraryItem("av9007199254740993", 9007199254740993L, "av9007199254740993", "", 0,
            input = "av9007199254740993")
    ))
    check(parsePersonalLibraryPage("{}").totalCount == null)
    check(parsePersonalLibraryPage("""{"totalCount":null}""").totalCount == null)
    check(runCatching { parsePersonalLibraryPage("{") }.exceptionOrNull() is IllegalArgumentException)
    check(runCatching { parsePersonalFolders("[]") }.exceptionOrNull() is IllegalArgumentException)

    val history = parseWatchHistoryPage("""
        {"cursor":{"max":8,"view_at":"32","business":"pgc"},"items":[
          {"id":"无入口"},{"business":"pgc","epid":"78","viewAt":12,"progressSec":-1},
          {"business":"cheese","epId":34}]}
    """)
    check(history.cursor == WatchHistoryCursor(8, 32, "pgc") && !history.hasMore)
    check(history.items.map { it.input } == listOf(
        "https://www.bilibili.com/bangumi/play/ep78", "https://www.bilibili.com/cheese/play/ep34"
    ))
    check(history.items.first().viewAtSec == 12L && history.items.first().progressSec == -1)
    check(history.items.last().progressSec == null)
    check(parseWatchHistoryPage("""{"cursor":{}}""").cursor == null)
    return "folders=${folders.size} library=${library.items.size} history=${history.items.size}"
}

private fun verifyDanmaku(): Int {
    val groups = Json.parseToJsonElement("""
        {"upItems":[
          {"timeSec":1,"content":" 甲 ","likes":" 9 ","count":4,"variants":[
            {"timeSec":2,"content":"甲"},{"timeSec":3.5,"content":"乙"},{"timeSec":4,"content":"丙"}]},
          {"timeSec":-1,"content":"无效","count":2,"variants":[{"timeSec":1,"content":"甲"}]}],
         "featuredItems":[null,{"timeSec":0,"content":"单条","count":2},
          {"timeSec":6,"content":"丁","count":2,"variants":[{"timeSec":7,"content":1}]},
          {"timeSec":8,"content":"戊","count":2,"variants":[{"timeSec":9,"content":"己"}]}]}
    """).jsonObject.mergedDanmaku()
    check(groups.size == 2)
    val up = groups.first()
    check(up.isUp && up.likes == 9 && up.count == 4)
    check(up.originals.map { it.seconds to it.text } == listOf(1.0 to "甲", 3.5 to "乙"))
    check(!groups.last().isUp && groups.last().likes == null)
    check(groups.last().originals.map { it.text } == listOf("戊", "己"))
    return groups.size
}

private fun verifyRichMedia(): String {
    val theme = RichMediaThemeSnapshot(
        isDark = true, isEditorial = false, canvasHex = "#111", cardHex = "#222",
        textPrimaryHex = "#333", textSecondaryHex = "#444", borderHex = "#555", accentHex = "#666",
        bodySize = 15.5f, bodyLineHeight = 22.5f, captionSize = 11.5f
    )
    val payload = Json.parseToJsonElement(encodeRichMediaPayload("svg", "<svg id=\"图\">\n</svg>", 320, theme))
    check(payload == Json.parseToJsonElement("""
        {"kind":"svg","source":"<svg id=\"图\">\n</svg>","maxWidthPx":320,
         "theme":{"isDark":true,"isEditorial":false,"canvas":"#111","card":"#222",
                  "textPrimary":"#333","textSecondary":"#444","border":"#555","accent":"#666",
                  "bodySize":15.5,"bodyLineHeight":22.5,"captionSize":11.5}}
    """))
    return payload.jsonObject.getValue("kind").jsonPrimitive.content
}

private fun verifyReadingInput() {
    val video = decodeReadingInput("""{"kind":"video","input":"av42"}""")
    check(video == ReadingInput.Video("av42"))
    val article = (decodeReadingInput("""
        {"kind":"article","article":{
          "kind":"opus","id":"112233445566778899","url":"https://t.bilibili.com/112233445566778899",
          "author":"作者甲","text":"分享内容","images":["https://i0.hdslb.com/bfs/new_dyn/a.jpg"],
          "comments":[{"source":"latest","uname":"乙","message":"勘误"}],"prompt":"参考材料"
        }}
    """) as ReadingInput.Article).article
    check(article.id == "112233445566778899" && article.author == "作者甲")
    check(article.text == "分享内容" && article.images.single().endsWith("a.jpg"))
    check(article.comments.single().contains("勘误"))
    check(article.attachment.name == "动态-112233445566778899.txt")
    check(article.attachment.text == "参考材料" && article.attachment.sizeBytes == 12L)
    check(runCatching { decodeReadingInput("""{"kind":"article"}""") }.isFailure)
}

internal fun verifyMobileProtocols(): String {
    verifyReadingInput()
    return "${verifyLibrary()} danmaku=${verifyDanmaku()} media=${verifyRichMedia()}"
}
