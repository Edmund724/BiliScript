package com.biliscript.reader

import platform.Foundation.NSDate
import platform.Foundation.NSDateFormatter
import platform.Foundation.NSLocale

internal actual fun localQuoteDate(): String =
    NSDateFormatter().apply {
        locale = NSLocale("en_US_POSIX")
        dateFormat = "yyyy-MM-dd"
    }.stringFromDate(NSDate())
