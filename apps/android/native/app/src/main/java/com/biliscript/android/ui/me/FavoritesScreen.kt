package com.biliscript.android.ui.me

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.biliscript.android.auth.BiliAuthManager
import com.biliscript.android.store.ReaderStore
import com.biliscript.mobile.me.FavoritesContent
import com.biliscript.mobile.me.folderQueryIdentifier
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

@Composable
internal fun FavoritesScreen(
    store: ReaderStore,
    onBack: () -> Unit,
    onOpenVideo: (input: String) -> Unit,
    onOpenAuthLogin: () -> Unit,
    modifier: Modifier = Modifier,
    authManager: BiliAuthManager = store.authManager
) {
    AndroidLibrary(store, authManager, "space", onOpenVideo) { accountState, officialError, openOfficial ->
        FavoritesContent(
            accountState = accountState,
            loadFolders = store::queryPersonalFolders,
            // 取消已开始的 QuickJS 求值会销毁 Android 的共享引擎。
            loadPreview = { folder -> withContext(NonCancellable) { store.queryFolderPreview(folder) } },
            loadVideos = { folder, page, keyword ->
                store.queryPersonalLibraryPage(
                    source = "folder",
                    folderIdentifier = folderQueryIdentifier(folder),
                    page = page,
                    keyword = keyword
                )
            },
            officialError = officialError,
            onBack = onBack,
            onOpenVideo = onOpenVideo,
            onOpenAuthLogin = onOpenAuthLogin,
            onOpenOfficialWeb = openOfficial,
            modifier = modifier
        )
    }
}
