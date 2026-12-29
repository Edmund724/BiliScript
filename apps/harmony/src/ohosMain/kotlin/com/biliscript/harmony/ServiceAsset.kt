@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.biliscript.harmony

import com.biliscript.mobile.reader.sha256Hex
import kotlin.uuid.Uuid
import kotlinx.cinterop.*
import platform.AssetStoreKit.AssetApi.*
import platform.AssetStoreKit.AssetType.*

internal class ServiceAsset(slot: String, hashed: Boolean = false) {
    private val alias = if (hashed) {
        "bs.asset.${slot.encodeToByteArray().sha256Hex().take(32)}"
    } else {
        "com.biliscript.sample.http.$slot"
    }

    fun save(endpoint: String, secret: String): String = write(endpoint, secret, Uuid.random().toString())

    fun prepareRollback(endpoint: String?): () -> Unit {
        val saved = endpoint?.let { reference(it) }
        if (saved == null) return { remove() }
        val secret = checkNotNull(resolve(endpoint, saved))
        return { write(endpoint, secret, saved) }
    }

    private fun write(endpoint: String, secret: String, reference: String): String = memScoped {
        val attrs = attributes(8)
        blob(attrs[2], ASSET_TAG_SECRET, secret)
        blob(attrs[3], ASSET_TAG_DATA_LABEL_CRITICAL_1, endpoint)
        blob(attrs[4], ASSET_TAG_DATA_LABEL_CRITICAL_2, reference)
        attrs[5].number(ASSET_TAG_CONFLICT_RESOLUTION, ASSET_CONFLICT_OVERWRITE)
        attrs[6].number(ASSET_TAG_ACCESSIBILITY, ASSET_ACCESSIBILITY_DEVICE_UNLOCKED)
        attrs[7].number(ASSET_TAG_SYNC_TYPE, ASSET_SYNC_TYPE_NEVER)
        OH_Asset_Add(attrs, 8u).checkAsset()
        reference
    }

    fun reference(endpoint: String): String? = query(endpoint, null)

    fun hasKey(endpoint: String): Boolean = reference(endpoint) != null

    fun resolve(endpoint: String, reference: String): String? = query(endpoint, reference)

    fun remove() = memScoped {
        val code = OH_Asset_Remove(attributes(2), 2u)
        if (code != ASSET_NOT_FOUND.toInt()) code.checkAsset()
    }

    private fun query(endpoint: String, reference: String?): String? = memScoped {
        val attrs = attributes(3)
        attrs[2].number(ASSET_TAG_RETURN_TYPE, if (reference == null) ASSET_RETURN_ATTRIBUTES else ASSET_RETURN_ALL)
        val result = alloc<Asset_ResultSet>()
        val code = OH_Asset_Query(attrs, 3u, result.ptr)
        if (code == ASSET_NOT_FOUND.toInt()) return@memScoped null
        code.checkAsset()
        try {
            check(result.count == 1u) { "Asset $ASSET_DATA_CORRUPTED" }
            val row = checkNotNull(result.results) { "Asset $ASSET_DATA_CORRUPTED" }
            if (row.text(ASSET_TAG_DATA_LABEL_CRITICAL_1) != endpoint) return@memScoped null
            val current = row.text(ASSET_TAG_DATA_LABEL_CRITICAL_2)
            if (reference == null) return@memScoped current
            if (reference != current) return@memScoped null
            row.text(ASSET_TAG_SECRET)
        } finally {
            OH_Asset_FreeResultSet(result.ptr)
        }
    }

    // Asset 分开检索附属信息加密和未加密的记录，增、查、删都需声明同一条件。
    private fun MemScope.attributes(count: Int): CPointer<Asset_Attr> {
        val attrs = allocArray<Asset_Attr>(count)
        blob(attrs[0], ASSET_TAG_ALIAS, alias)
        attrs[1].tag = ASSET_TAG_REQUIRE_ATTR_ENCRYPTED
        attrs[1].value.boolean = true
        return attrs
    }
}

private fun Int.checkAsset() = check(this == ASSET_SUCCESS.toInt()) { "Asset $this" }

private fun Asset_Attr.number(key: UInt, number: UInt) {
    tag = key
    value.u32 = number
}

private fun MemScope.blob(attr: Asset_Attr, key: UInt, text: String) {
    require(text.isNotEmpty()) { "Asset $ASSET_INVALID_ARGUMENT" }
    val bytes = text.encodeToByteArray()
    val pinned = bytes.pin()
    defer {
        bytes.fill(0)
        pinned.unpin()
    }
    attr.tag = key
    attr.value.blob.data = pinned.addressOf(0).reinterpret()
    attr.value.blob.size = bytes.size.toUInt()
}

private fun CPointer<Asset_Result>.text(tag: UInt): String {
    val blob = OH_Asset_ParseAttr(this, tag)?.pointed?.value?.blob ?: error("Asset $ASSET_DATA_CORRUPTED")
    val bytes = blob.data?.readBytes(blob.size.toInt()) ?: error("Asset $ASSET_DATA_CORRUPTED")
    return try {
        bytes.decodeToString()
    } finally {
        bytes.fill(0)
    }
}
