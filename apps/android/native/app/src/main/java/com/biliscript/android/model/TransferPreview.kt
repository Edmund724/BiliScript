package com.biliscript.android.model

import org.json.JSONArray

internal data class TransferEntry(
    val index: Int,
    val kind: String,
    val name: String,
    val baseUrl: String,
    val previousBaseUrl: String,
    val status: String
)

internal class TransferPreview(val token: String, val entries: List<TransferEntry>) {
    companion object {
        fun fromJson(token: String, rows: JSONArray) = TransferPreview(token, List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            TransferEntry(
                index = row.getInt("index"),
                kind = row.getString("kind"),
                name = row.getString("name"),
                baseUrl = row.getString("baseUrl"),
                previousBaseUrl = row.getString("previousBaseUrl"),
                status = row.getString("status")
            )
        })
    }
}
