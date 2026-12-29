package com.biliscript.mobile.me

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
