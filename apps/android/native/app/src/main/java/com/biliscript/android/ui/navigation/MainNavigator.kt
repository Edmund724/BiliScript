package com.biliscript.android.ui.navigation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSerializable
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import kotlinx.serialization.Serializable
import kotlinx.serialization.serializer
import java.util.UUID

@Serializable
internal data class MainEntry(
    val route: MainRoute,
    val id: String = UUID.randomUUID().toString()
) : NavKey

@Composable
internal fun rememberMainNavigator(initialOnboarded: Boolean): MainNavigator {
    val stack = rememberSerializable(serializer = serializer<NavBackStack<MainEntry>>()) {
        NavBackStack(MainEntry(if (initialOnboarded) HomeRoute else OnboardingRoute))
    }
    val favoritesId = rememberSaveable { mutableStateOf<String?>(null) }
    return remember(stack, favoritesId) { MainNavigator(stack, favoritesId) }
}

internal class MainNavigator(
    private val stack: NavBackStack<MainEntry>,
    favoritesId: MutableState<String?>
) {
    private var savedFavoritesId by favoritesId
    val current: MainRoute get() = stack.last().route

    fun navigate(route: MainRoute) {
        stack.add(MainEntry(route))
    }

    fun navigateSingleTop(route: MainRoute) {
        if (current::class == route::class) {
            stack[stack.lastIndex] = stack.last().copy(route = route)
            return
        }
        navigate(route)
    }

    fun openFavorites() {
        if (current == FavoritesRoute) return
        val id = savedFavoritesId
        savedFavoritesId = null
        stack.add(if (id == null) MainEntry(FavoritesRoute) else MainEntry(FavoritesRoute, id))
    }

    fun back() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    fun completeOnboarding() {
        stack[stack.lastIndex] = MainEntry(HomeRoute)
    }

    fun returnToHome(saveFavorites: Boolean) {
        if (current == HomeRoute) return
        if (saveFavorites && current == FavoritesRoute) savedFavoritesId = stack.last().id
        if (stack.first().route != HomeRoute) stack[0] = MainEntry(HomeRoute)
        stack.subList(1, stack.size).clear()
    }

    @Composable
    fun entries(content: @Composable (MainRoute) -> Unit): List<NavEntry<MainEntry>> {
        val screen by rememberUpdatedState(content)
        // 收藏夹打开视频后，保留装饰器管理的页面状态，但不让系统返回键回到收藏夹。
        val retained = savedFavoritesId?.let { stack + MainEntry(FavoritesRoute, it) } ?: stack
        val entries = rememberDecoratedNavEntries(
            backStack = retained,
            entryDecorators = listOf(
                rememberSaveableStateHolderNavEntryDecorator(),
                rememberViewModelStoreNavEntryDecorator()
            )
        ) { entry ->
            NavEntry(entry, contentKey = entry.id) { screen(it.route) }
        }
        return entries.take(stack.size)
    }
}
