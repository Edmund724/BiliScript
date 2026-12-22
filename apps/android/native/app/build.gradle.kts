import groovy.json.JsonSlurper
import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val workspace = rootDir.resolve("../../..")
val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String
val (major, minor, patch) = appVersion.split('.').map(String::toInt)

data class ResolvedReleaseSigning(
    val storeFile: File,
    val storePassword: String,
    val keyAlias: String,
    val keyPassword: String
)

fun resolveReleaseSigning(): ResolvedReleaseSigning? {
    val envPath = System.getenv("BILISCRIPT_ANDROID_KEYSTORE_PATH")?.trim().orEmpty()
    val envStorePassword = System.getenv("BILISCRIPT_ANDROID_KEYSTORE_STORE_PASSWORD").orEmpty()
    val envKeyAlias = System.getenv("BILISCRIPT_ANDROID_KEYSTORE_KEY_ALIAS")?.trim().orEmpty()
    val envKeyPassword = System.getenv("BILISCRIPT_ANDROID_KEYSTORE_KEY_PASSWORD").orEmpty()

    if (envPath.isNotEmpty() || envStorePassword.isNotEmpty() || envKeyAlias.isNotEmpty() || envKeyPassword.isNotEmpty()) {
        val resolvedStore = File(envPath)
        if (envPath.isEmpty() || envStorePassword.isEmpty() || envKeyAlias.isEmpty() || !resolvedStore.isFile) {
            return null
        }
        return ResolvedReleaseSigning(
            storeFile = resolvedStore,
            storePassword = envStorePassword,
            keyAlias = envKeyAlias,
            keyPassword = envKeyPassword.ifEmpty { envStorePassword }
        )
    }

    val candidateProps = listOf(
        rootDir.resolve("keystore.properties"),
        File(System.getProperty("user.home"), ".biliscript-keys/keystore.properties")
    )

    for (propsFile in candidateProps) {
        if (!propsFile.isFile) continue
        val props = Properties()
        propsFile.inputStream().use { props.load(it) }
        val rawStore = props.getProperty("storeFile")?.trim().orEmpty()
        val storePassword = props.getProperty("storePassword").orEmpty()
        val keyAlias = props.getProperty("keyAlias")?.trim().orEmpty()
        val keyPassword = props.getProperty("keyPassword").orEmpty().ifEmpty { storePassword }
        if (rawStore.isEmpty() || storePassword.isEmpty() || keyAlias.isEmpty()) continue
        val storeCandidate = File(rawStore)
        val resolvedStore = if (storeCandidate.isAbsolute) storeCandidate else propsFile.parentFile.resolve(rawStore)
        if (!resolvedStore.isFile) continue
        return ResolvedReleaseSigning(
            storeFile = resolvedStore,
            storePassword = storePassword,
            keyAlias = keyAlias,
            keyPassword = keyPassword
        )
    }
    return null
}

val releaseSigning = resolveReleaseSigning()
val evaluateAsr = providers.environmentVariable("BILISCRIPT_ASR_EVAL").orNull == "1"
val evaluateOcr = providers.environmentVariable("BILISCRIPT_OCR_EVAL").orNull == "1"
require(!evaluateAsr || !evaluateOcr) { "请分别构建 ASR 和 OCR 评测包。" }
// 增量打包移除模型后仍可能保留大块 ZIP 空间，评测与常规仪器包单独构建。
if (evaluateAsr) layout.buildDirectory.set(layout.projectDirectory.dir("build/asr-eval"))
if (evaluateOcr) layout.buildDirectory.set(layout.projectDirectory.dir("build/ocr-eval"))

android {
    namespace = "com.biliscript.android"
    compileSdk = rootProject.extra["compileSdkVersion"] as Int
    buildToolsVersion = "36.0.0"
    sourceSets.getByName("androidTest").assets.directories.add(workspace.resolve("tests/fixtures/native-widgets").path)
    sourceSets.getByName("androidTest").assets.directories.add(workspace.resolve("tests/fixtures/cross-platform").path)
    if (evaluateAsr) {
        sourceSets.getByName("androidTest").apply {
            kotlin.directories.add(workspace.resolve("eval/asr/android/src").path)
            assets.directories.add(workspace.resolve("eval/out/android-asr/assets").path)
        }
    }

    if (evaluateOcr) {
        sourceSets.getByName("androidTest").apply {
            kotlin.directories.add(workspace.resolve("eval/ocr/android").path)
            assets.directories.add(workspace.resolve("eval/out/android-ocr/assets").path)
        }
    }

    sourceSets.getByName("main").assets.directories.add(
        layout.buildDirectory.dir("generated/settingsSearchAssets").get().asFile.path
    )
    defaultConfig {
        applicationId = "com.biliscript.android"
        minSdk = 29
        targetSdk = 37
        versionName = appVersion
        versionCode = major * 1_000_000 + minor * 1_000 + patch
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    if (releaseSigning != null) {
        signingConfigs {
            create("release") {
                storeFile = releaseSigning.storeFile
                storePassword = releaseSigning.storePassword
                keyAlias = releaseSigning.keyAlias
                keyPassword = releaseSigning.keyPassword
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            ndk {
                abiFilters += setOf("arm64-v8a", "x86_64")
            }
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            ndk {
                abiFilters += setOf("arm64-v8a")
            }
            if (releaseSigning != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

val bundleAndroidAssets = tasks.register<Exec>("bundleAndroidAssets") {
    workingDir(rootDir.parentFile)
    if (System.getProperty("os.name").startsWith("Windows")) {
        commandLine("cmd", "/d", "/c", "pnpm", "build")
    } else {
        commandLine("pnpm", "build")
    }
    inputs.files(fileTree(rootDir.parentFile) {
        include(
            "src/core-worker/**",
            "src/rich-media/**",
            "src/settings-contract.ts",
            "scripts/build-core-worker.mjs",
            "scripts/build-rich-media.mjs",
            "scripts/check-rich-media.mjs",
            "tsconfig.json",
            "tsconfig.rich-media.json",
            "package.json"
        )
    })
    inputs.files(fileTree(workspace.resolve("packages/core")) {
        include("src/**", "env/**", "tsconfig.json", "package.json")
    })
    inputs.files(fileTree(workspace.resolve("packages/reader")) {
        include(
            "src/ui/math-render.ts",
            "src/ui/mermaid-render.ts",
            "src/ui/svg-render.ts",
            "src/ui/markdown-block-constants.ts",
            "src/ui/graphic-card-shell.ts",
            "src/ui/icon-registry.ts",
            "src/ui/icon-svg.ts",
            "src/ui/player-icons.generated.ts",
            "src/ui/ui-icons.generated.ts",
            "src/ui/copy-feedback.ts",
            "src/ui/reading-icons.ts",
            "src/ui/trigger-motion.ts",
            "src/ui/spring-motion.ts",
            "src/shared/active-host.ts",
            "src/shared/cross-doc.ts",
            "tsconfig.json",
            "package.json"
        )
    })
    inputs.files(fileTree(workspace.resolve("scripts")) {
        include(
            "vendor-mermaid-slim.mjs",
            "vendor-d3-slim.mjs",
            "vendor-marked-stub.mjs",
            "vendor-iconify-stub.mjs",
            "vendor-lodash-root-stub.mjs"
        )
    })
    inputs.files(
        workspace.resolve("pnpm-lock.yaml"),
        workspace.resolve("tsconfig.json")
    )
    outputs.dir("src/main/assets")
}

val checkTypography = tasks.register("checkTypography") {
    val sources = fileTree("src/main/java/com/biliscript/android") {
        include("**/*.kt")
        exclude("ui/theme/BiliScriptTypography.kt")
    }
    inputs.files(sources)
    doLast {
        val rawType = Regex("""\.(sp|em)\b|\b(FontWeight|FontFamily)\s*[.(]""")
        val violations = sources.flatMap { file ->
            file.readLines().mapIndexedNotNull { index, line ->
                val code = line.substringBefore("//").trimStart()
                if (code.startsWith("*") || !rawType.containsMatchIn(code)) null
                else "${file.name}:${index + 1}"
            }
        }
        check(violations.isEmpty()) {
            "请在 BiliScriptTypography.kt 定义排版样式，以下位置直接使用了字体、字重或排版单位：${violations.joinToString()}"
        }
    }
}

val syncSettingsSearchIndex = tasks.register<Sync>("syncSettingsSearchIndex") {
    from(workspace.resolve("packages/core/src/settings/search-index.json"))
    rename { "settings-search-index.json" }
    into(layout.buildDirectory.dir("generated/settingsSearchAssets"))
}

tasks.named("preBuild") {
    dependsOn(syncSettingsSearchIndex, bundleAndroidAssets, checkTypography)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.08.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.0")
    implementation("androidx.navigation:navigation-compose:2.9.0")
    implementation("androidx.window:window:1.5.0")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    implementation("io.github.dokar3:quickjs-kt:1.0.5")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.24.3")
    implementation("com.google.zxing:core:3.5.3")
    val cameraVersion = "1.7.0"
    implementation("androidx.camera:camera-camera2:$cameraVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraVersion")
    implementation("androidx.camera:camera-compose:$cameraVersion")
    implementation("com.google.crypto.tink:tink-android:1.24.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
