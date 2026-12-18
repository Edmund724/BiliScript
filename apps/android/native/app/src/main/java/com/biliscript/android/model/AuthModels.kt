package com.biliscript.android.model

import androidx.compose.runtime.Immutable

@Immutable
internal sealed interface AuthAccountState {
    data object Anonymous : AuthAccountState

    data object Refreshing : AuthAccountState

    @Immutable
    data class Authenticated(
        val mid: Long,
        val uname: String,
        val faceUrl: String? = null
    ) : AuthAccountState
}

@Immutable
internal data class PersonalFolderItem(
    val id: String,
    val title: String,
    val count: Int,
    val kind: String,
    val seasonId: String? = null
)

@Immutable
internal data class PersonalLibraryItem(
    val bvid: String,
    val aid: Long,
    val title: String,
    val author: String,
    val durationSec: Int,
    val coverUrl: String? = null,
    val input: String,
    val extraMeta: String? = null
)

@Immutable
internal data class PersonalLibraryPage(
    val items: List<PersonalLibraryItem>,
    val hasMore: Boolean,
    val page: Int,
    val totalCount: Int? = null
)

@Immutable
internal data class WatchHistoryCursor(
    val max: Long = 0L,
    val viewAt: Long = 0L,
    val business: String = ""
)

@Immutable
internal data class WatchHistoryItem(
    val id: String,
    val bvid: String,
    val aid: Long,
    val epId: Long,
    val business: String,
    val title: String,
    val author: String,
    val durationSec: Int,
    val progressSec: Int?,
    val viewAtSec: Long,
    val input: String,
    val partTitle: String? = null,
    val coverUrl: String? = null
)

@Immutable
internal data class WatchHistoryPage(
    val items: List<WatchHistoryItem>,
    val hasMore: Boolean,
    val cursor: WatchHistoryCursor?
)
