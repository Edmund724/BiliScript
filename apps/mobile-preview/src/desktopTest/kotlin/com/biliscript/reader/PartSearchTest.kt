package com.biliscript.reader

import com.biliscript.mobile.reader.PartSearchRequest
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PartSearchTest {
    @Test fun workerMatchesDesktopDirectoryCoverageAndQuotes() = runBlocking {
        val sample = File("../../tests/fixtures/bilibili/part-search.json").readText().asObject()
        val video = sample.getValue("video").jsonObject
        val bodies = sample.getValue("bodies").jsonObject
        val players = mutableListOf<String>()
        val replay = Replay(::asset, fixture = { url, _ ->
            when {
                "/x/web-interface/view?" in url -> """{"code":0,"data":$video}"""
                "/x/player/" in url -> {
                    val cid = url.substringAfter("cid=").substringBefore("&")
                    players.add(cid)
                    val tracks = when (cid) {
                        "12" -> """[{"id":22,"lan":"zh-CN","subtitle_url":"https://aisubtitle.hdslb.com/bfs/12.json"}]"""
                        else -> "[]"
                    }
                    """{"code":0,"data":{"subtitle":{"subtitles":$tracks}}}"""
                }
                url.endsWith("/bfs/12.json") -> """{"body":${bodies.getValue("12")}}"""
                else -> null
            }
        }) {}
        DesktopSession(replay).use { host ->
            val query = PartSearchRequest(sample.string("keyword"), "video", sample.string("titleKeyword"))
            val payload = buildJsonObject {
                put("bvid", video.string("bvid"))
                put("query", query.json().asObject())
                put("cache", buildJsonObject {
                    put("11", bodies.getValue("11"))
                    put("15", bodies.getValue("15"))
                })
            }
            val response = host.reader.evaluateWorker(payload, """
                const family = "biliscript_subtitle_cache_";
                const key = cid => "bilibili|" + input.bvid + "|" + cid;
                for (const [cid, body] of Object.entries(input.cache)) {
                    __bsStorage.storeArtifact(family, key(cid), family + input.bvid + "_" + cid + "_id_22", JSON.stringify(body));
                }
                return JSON.stringify(await biliscriptCore.reader.searchParts(key("11"), input.query));
            """)
            assertEquals(sample.getValue("expected"), Json.parseToJsonElement(response))
            assertEquals(listOf("12", "13"), players.sorted())
            assertTrue(replay.idle)
        }
    }
}
