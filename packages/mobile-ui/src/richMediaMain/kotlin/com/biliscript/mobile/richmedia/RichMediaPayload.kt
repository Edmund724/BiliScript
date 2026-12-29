package com.biliscript.mobile.richmedia

internal fun RichMediaBlockSpec.renderPayload(width: Int, theme: RichMediaThemeSnapshot) =
    encodeRichMediaPayload(kind.wireName(), source, width, theme)
