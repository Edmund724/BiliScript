package com.biliscript.android

import android.content.ClipboardManager
import android.content.Context
import org.json.JSONObject

internal fun ReaderHost.registerMobileCommands(
    context: Context,
    storage: NativeStorage,
    evaluate: suspend (String, String) -> String
) {
    register("open") { args ->
        val input = args.opt(0)
        require(input is String && input.isNotBlank()) { "请输入 B 站视频链接或视频编号。" }
        open(input).json
    }
    register("pasteVideo") {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val text = clipboard?.primaryClip?.getItemAt(0)?.text?.toString()?.trim().orEmpty()
        val link = Regex("""https://(?:(?:www\.|m\.)?bilibili\.com|b23\.tv|bili2233\.cn)/[^\s，。】]+""",
            RegexOption.IGNORE_CASE).find(text)?.value
        val input = link ?: text.takeIf { it.matches(Regex("""(?i)BV[a-z0-9]+|av\d+|(?:bangumi|pgc|cheese|pugv):(?:ep|ss)\d+""")) }
        require(!input.isNullOrEmpty()) { "剪贴板中未找到 B 站视频，请复制视频链接或编号后重试。" }
        JSONObject.quote(input)
    }
    register("listHistory") { args ->
        val keyword = JSONObject.quote(args.optString(0))
        evaluate("biliscriptCore.reader.history.list($keyword).then(JSON.stringify)", "无法读取本地历史，请稍后重试。")
    }
    register("deleteHistory") { args ->
        val key = JSONObject.quote(args.getString(0))
        evaluate("biliscriptCore.reader.history.remove($key).then(() => 'null')", "无法删除本地历史，请稍后重试。")
    }
    register("getSettings") {
        evaluate("biliscriptCore.reader.getSettings().then(JSON.stringify)", "无法读取阅读设置，请重试。")
    }
    register("getPreferences") {
        evaluate(
            """biliscriptCore.storage.get("sync","androidPreferences").then(value => JSON.stringify(value ?? {}))""",
            "无法读取阅读偏好，请重试。"
        )
    }
    register("savePreferences") { args ->
        val input = args.getJSONObject(0)
        val value = JSONObject()
        if (input.has("onboarded")) {
            val flag = input.opt("onboarded")
            require(flag is Boolean) { "引导状态无效，请重新完成引导。" }
            value.put("onboarded", flag)
        }
        if (input.has("mode")) {
            val mode = input.optString("mode")
            require(mode in setOf("system", "light", "dark")) { "显示模式无效，请重新选择。" }
            value.put("mode", mode)
        }
        if (input.has("palette")) {
            val palette = input.optString("palette")
            require(palette in setOf("flyme", "editorial")) { "阅读配色无效，请重新选择。" }
            value.put("palette", palette)
        }
        evaluate(
            """biliscriptCore.storage.set("sync","androidPreferences",$value).then(() => "null")""",
            "无法保存阅读偏好，请检查设备存储空间后重试。"
        )
    }
    register("cacheBytes") { storage.getCacheTotalBytes().toString() }
    register("clearCache") {
        storage.clearCache()
        "null"
    }
}
