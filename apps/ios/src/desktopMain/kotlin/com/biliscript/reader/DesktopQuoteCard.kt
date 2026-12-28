package com.biliscript.reader

import java.time.LocalDate

internal actual fun localQuoteDate(): String = LocalDate.now().toString()
