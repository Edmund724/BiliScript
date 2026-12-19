package com.biliscript.android.ui

import com.biliscript.android.model.ProviderItem

internal fun ProviderItem.modelLabel(model: String): String = modelLabels[model] ?: model
