package com.biliscript.mobile.reader

// 只保存可重新生成的内容。宿主按视频代次隔离删除前的会话，写入和淘汰在同一事务内完成。
interface DerivedCacheArchive {
    fun readDerived(key: String): String?
    fun derivedMetadata(): String?
    fun updateDerived(rows: String, removed: String): Boolean
    fun touchDerived(key: String, nowMs: Long)
}
