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
