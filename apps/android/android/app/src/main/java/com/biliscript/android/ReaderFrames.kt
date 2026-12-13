package com.biliscript.android

import android.os.Handler
import com.getcapacitor.JSObject
import org.json.JSONObject

internal class ReaderFrames(private val main: Handler, private val send: (JSObject) -> Unit) {
    private val pending = mutableListOf<JSObject>()
    private val flush = Runnable {
        pending.forEach(send)
        pending.clear()
    }

    fun accept(event: JSObject) {
        val type = event.optString("type")
        val chat = event.optJSONObject("event")?.optString("type")
        if (type !in deltas && !(type == "chat" && chat in textEvents)) {
            main.removeCallbacks(flush)
            flush.run()
            send(event)
            return
        }

        if (pending.isEmpty()) main.postDelayed(flush, 40L)
        val last = pending.lastOrNull {
            it.optString("requestId") == event.optString("requestId") && it.optString("type") == type
        }
        if (last == null || !merge(last, event)) pending.add(event)
    }

    fun clear() {
        main.removeCallbacks(flush)
        pending.clear()
    }

    private fun merge(previous: JSONObject, next: JSONObject): Boolean {
        when (next.getString("type")) {
            "progress" -> {
                previous.put("message", next.getString("message"))
                previous.put("fraction", next.opt("fraction"))
            }
            "overview-delta" -> previous.put("text", previous.getString("text") + next.getString("text"))
            "chat" -> {
                val a = previous.getJSONObject("event")
                val b = next.getJSONObject("event")
                if (a.getString("type") != b.getString("type")) return false
                a.put("data", a.getString("data") + b.getString("data"))
            }
            "translation-delta" -> {
                val items = previous.getJSONArray("items")
                if (previous.getInt("startIndex") + items.length() != next.getInt("startIndex")) return false
                val appended = next.getJSONArray("items")
                for (index in 0 until appended.length()) items.put(appended.get(index))
            }
        }
        return true
    }

    private companion object {
        val deltas = setOf("progress", "overview-delta", "translation-delta")
        val textEvents = setOf("token", "reasoning")
    }
}
