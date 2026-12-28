package com.biliscript.reader

import com.biliscript.mobile.me.*
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

// 只调用打包的片单查询。用户输入、目录编号和游标始终经 worker 的 JSON 数据入口传递。
private suspend fun CoreReader.personalLibrary(input: JsonObject): String = evaluateWorker(input, """
    switch (input.source) {
        case "profile":
            return JSON.stringify(await biliscriptCore.auth.probeAccount());
        case "history":
            return JSON.stringify(await biliscriptCore.watchHistory.query(input));
        case "preview":
            return JSON.stringify(await biliscriptCore.auth.queryFolderPreview(input.id, input.kind));
        default:
            return JSON.stringify(await biliscriptCore.collections.query(input));
    }
""")

internal class BiliAccountLibrary(private val reader: CoreReader, private val permit: BiliPermit) {
    private suspend fun <T> read(
        source: String, fallback: String, params: JsonObjectBuilder.() -> Unit = {}, parse: (String) -> T
    ): Result<T> = try {
        permit.checkActive()
        val raw = reader.personalLibrary(buildJsonObject {
            put("source", source)
            params()
        })
        permit.checkActive()
        Result.success(parse(raw))
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Result.failure(IllegalStateException(permit.suspension?.message ?: fallback))
    }

    // 工具只可传递 worker 已校验的只读片单参数。账号引擎独立执行，模型引擎不持有 Cookie。
    suspend fun queryFromChat(input: JsonObject): String {
        val source = input.string("source")
        require(source in setOf("history", "watchlater", "folders", "folder", "all"))
        return read(source, "无法查询 B 站个人片单，请检查登录状态后重试。", {
            input.forEach { (key, value) -> if (key != "source") put(key, value) }
        }) { it }.getOrThrow()
    }

    suspend fun profile() = read("profile", "无法核实 B 站账号，请检查网络后重试。") {
        val profile = it.asObject()
        check(profile["isLogin"]?.jsonPrimitive?.boolean == true)
        check(profile["mid"]?.jsonPrimitive?.long == permit.mid)
        val name = profile["uname"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty().ifEmpty { "UID ${permit.mid}" }
        AuthAccountState.Authenticated(permit.mid, name, profile["face"]?.jsonPrimitive?.contentOrNull)
    }

    suspend fun folders() = read("folders", "收藏目录加载失败，请检查网络后重试。", parse = ::parsePersonalFolders)

    suspend fun preview(folder: PersonalFolderItem) = read("preview", "收藏预览加载失败，请刷新目录。", {
        put("id", folder.id)
        put("kind", folder.kind)
    }) { parsePersonalLibraryPage(it).items }

    suspend fun videos(folder: PersonalFolderItem, page: Int, keyword: String) =
        read("folder", "收藏列表加载失败，请检查网络后重试。", {
            put("folder", folderQueryIdentifier(folder))
            put("page", page)
            put("pageSize", 20)
            if (keyword.isNotBlank()) put("keyword", keyword)
        }, ::parsePersonalLibraryPage)

    suspend fun watchLater(page: Int, size: Int, keyword: String) =
        read("watchlater", "稍后再看加载失败，请检查网络后重试。", {
            put("page", page)
            put("pageSize", size)
            if (keyword.isNotBlank()) put("keyword", keyword)
        }, ::parsePersonalLibraryPage)

    suspend fun history(cursor: WatchHistoryCursor?, size: Int) =
        read("history", "观看历史加载失败，请检查网络后重试。", {
            put("pageSize", size)
            cursor?.let {
                put("max", it.max)
                put("viewAt", it.viewAt)
                put("business", it.business)
            }
        }, ::parseWatchHistoryPage)
}
