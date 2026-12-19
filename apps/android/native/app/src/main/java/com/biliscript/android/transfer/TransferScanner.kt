package com.biliscript.android.transfer

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.compose.CameraXViewfinder
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.viewfinder.core.ImplementationMode
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.biliscript.android.ui.theme.BiliScriptSpacing
import com.biliscript.android.ui.theme.BiliScriptTheme
import com.biliscript.android.ui.theme.BiliSecondaryButton
import com.biliscript.android.ui.theme.LocalWindowFold
import com.biliscript.android.ui.theme.cardRadius
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor

@Composable
internal fun TransferCamera(onScan: (String) -> Unit, onCancel: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val scan by rememberUpdatedState(onScan)
    val cancel by rememberUpdatedState(onCancel)
    var granted by remember {
        mutableStateOf(context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it) {
            granted = true
        } else {
            Toast.makeText(context, "未获相机权限，请在系统设置中允许相机访问后重新扫码。", Toast.LENGTH_LONG).show()
            cancel()
        }
    }
    if (!granted) {
        LaunchedEffect(Unit) { permission.launch(Manifest.permission.CAMERA) }
        return
    }

    var surface by remember(owner) { mutableStateOf<SurfaceRequest?>(null) }
    LaunchedEffect(owner) {
        val result = try {
            ProcessCameraProvider.awaitInstance(context).scanTransfer(owner) { surface = it }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            Toast.makeText(context, "无法打开相机，请检查相机是否可用后重试。", Toast.LENGTH_LONG).show()
            cancel()
            return@LaunchedEffect
        }
        scan(result)
    }
    surface?.let {
        CameraXViewfinder(
            surfaceRequest = it,
            modifier = Modifier.fillMaxSize(),
            implementationMode = ImplementationMode.EMBEDDED
        )
    }
}

@Composable
internal fun TransferScanner(recognized: Boolean, onCancel: () -> Unit, camera: @Composable () -> Unit) {
    val fold = LocalWindowFold.current
    val colors = BiliScriptTheme.colors
    val cancelButton: @Composable () -> Unit = {
        BiliSecondaryButton("取消扫码", onCancel, Modifier.widthIn(min = 168.dp))
    }
    if (fold != null && !fold.vertical) {
        Dialog(
            onDismissRequest = onCancel,
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
        ) {
            val density = LocalDensity.current
            var previewHeight by remember(fold) { mutableStateOf(0.dp) }
            Surface(Modifier.fillMaxSize(), color = colors.canvas) {
                Column(
                    modifier = Modifier.fillMaxSize().safeDrawingPadding(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(Modifier.fillMaxWidth().height(previewHeight).onGloballyPositioned { coordinates ->
                        val top = coordinates.windowToLocal(Offset(0f, fold.bounds.top.toFloat())).y
                        previewHeight = with(density) { top.coerceAtLeast(0f).toDp() }
                    }) {
                        ScanPreview(recognized, camera)
                    }
                    Spacer(Modifier.height(with(density) { fold.bounds.height.toDp() }))
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { cancelButton() }
                }
            }
        }
        return
    }
    BackHandler(onBack = onCancel)
    Column(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.section)
    ) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            ScanPreview(recognized, camera)
        }
        cancelButton()
    }
}

@Composable
private fun ScanPreview(recognized: Boolean, camera: @Composable () -> Unit) {
    val colors = BiliScriptTheme.colors
    Box(Modifier.fillMaxSize().padding(BiliScriptSpacing.group), contentAlignment = Alignment.Center) {
        Box(
            modifier = Modifier.sizeIn(maxWidth = 360.dp, maxHeight = 360.dp)
                .aspectRatio(1f)
                .clip(RoundedCornerShape(colors.cardRadius))
                .background(colors.card),
            contentAlignment = Alignment.Center
        ) {
            if (recognized) {
                Column(
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BiliScriptSpacing.item)
                ) {
                    Icon(Icons.Outlined.CheckCircle, null, Modifier.size(48.dp), tint = colors.success)
                    Text("已识别二维码", style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
                }
            } else {
                camera()
            }
        }
    }
}

private suspend fun ProcessCameraProvider.scanTransfer(
    owner: LifecycleOwner,
    showPreview: (SurfaceRequest) -> Unit
): String {
    val camera = if (hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) {
        CameraSelector.DEFAULT_BACK_CAMERA
    } else {
        CameraSelector.DEFAULT_FRONT_CAMERA
    }
    val preview = Preview.Builder().build().apply { setSurfaceProvider(showPreview) }
    val resolution = ResolutionStrategy(Size(1280, 960), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
    val analysis = ImageAnalysis.Builder()
        .setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(resolution).build())
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
    val result = CompletableDeferred<String>()
    val observer = Observer<CameraState> { state ->
        if (state.error != null) result.completeExceptionally(IllegalStateException())
    }
    var luma = ByteArray(0)
    analysis.setAnalyzer(Dispatchers.Default.asExecutor()) { frame ->
        try {
            val plane = frame.planes.first()
            val buffer = plane.buffer
            if (luma.size != buffer.remaining()) luma = ByteArray(buffer.remaining())
            buffer.get(luma)
            decodeTransferQr(luma, plane.rowStride, frame.width, frame.height)?.let { result.complete(it) }
        } finally {
            frame.close()
        }
    }
    try {
        val state = bindToLifecycle(owner, camera, preview, analysis).cameraInfo.cameraState
        state.observe(owner, observer)
        try {
            return result.await()
        } finally {
            state.removeObserver(observer)
        }
    } finally {
        analysis.clearAnalyzer()
        unbind(preview, analysis)
    }
}

private val pureQrHints = mapOf(DecodeHintType.PURE_BARCODE to true)

internal fun decodeTransferQr(luma: ByteArray, stride: Int, width: Int, height: Int): String? {
    val source = PlanarYUVLuminanceSource(luma, stride, height, 0, 0, width, height, false)
    return try {
        val bitmap = BinaryBitmap(HybridBinarizer(source))
        val reader = QRCodeReader()
        try {
            reader.decode(bitmap).text
        } catch (_: ReaderException) {
            // 高密度码的数据区可能被误认成定位图案。仅有白边时复用二值图按正向单码采样。
            val matrix = bitmap.blackMatrix
            val (left, top) = matrix.topLeftOnBit ?: return null
            if (left == 0 || top == 0 || matrix.bottomRightOnBit[1] == height - 1) return null
            reader.decode(bitmap, pureQrHints).text
        }
    } catch (_: ReaderException) {
        null
    }
}
