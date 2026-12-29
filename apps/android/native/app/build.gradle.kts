import groovy.json.JsonSlurper
import java.io.File
import java.util.Properties
import org.gradle.api.artifacts.component.ModuleComponentIdentifier

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val workspace = rootDir.resolve("../../..")
val mobileCoreKotlin = workspace.resolve("packages/mobile-core/src/commonMain/kotlin")
val mobileUi = workspace.resolve("packages/mobile-ui/src/commonMain/kotlin")
val mobileMaterial = workspace.resolve("packages/mobile-ui/src/materialMain/kotlin")
val mobileRichMedia = workspace.resolve("packages/mobile-ui/src/richMediaMain/kotlin")
val settingsAssets = layout.buildDirectory.dir("generated/settingsSearchAssets")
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

android {
    namespace = "com.biliscript.android"
    compileSdk = rootProject.extra["compileSdkVersion"] as Int
    compileSdkMinor = 1
    buildToolsVersion = "36.0.0"
    sourceSets.getByName("main").kotlin.directories.add(mobileCoreKotlin.path)
    sourceSets.getByName("main").kotlin.directories.add(mobileUi.path)
    sourceSets.getByName("main").kotlin.directories.add(mobileMaterial.path)
    sourceSets.getByName("main").kotlin.directories.add(mobileRichMedia.path)
    sourceSets.getByName("main").kotlin.directories.add(workspace.resolve("vendor/maradona/src/commonMain/kotlin").path)
    sourceSets.getByName("androidTest").kotlin.directories.add(workspace.resolve("packages/mobile-core/src/protocolTest/kotlin").path)
    sourceSets.getByName("androidTest").assets.directories.add(workspace.resolve("tests/fixtures/native-widgets").path)
    sourceSets.getByName("androidTest").assets.directories.add(workspace.resolve("tests/fixtures/cross-platform").path)
    sourceSets.getByName("androidTest").assets.directories.add(workspace.resolve("tests/fixtures/bilibili/bilingual-walkthrough").path)

    sourceSets.getByName("main").assets.directories.add(settingsAssets.get().asFile.path)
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
    val modules = providers.provider {
        configurations.getByName("releaseRuntimeClasspath").incoming.resolutionResult.allComponents
            .mapNotNull { it.id as? ModuleComponentIdentifier }
            .map { "${it.group}:${it.module}:${it.version}" }
            .toSortedSet().joinToString("\n")
    }
    inputs.property("releaseModules", modules)
    doFirst { environment("BILISCRIPT_ANDROID_MODULES", modules.get()) }
    workingDir(rootDir.parentFile)
    if (System.getProperty("os.name").startsWith("Windows")) {
        commandLine("cmd", "/d", "/c", "pnpm", "build")
    } else {
        commandLine("pnpm", "build")
    }
    inputs.files(fileTree(rootDir.parentFile) {
        include(
            "scripts/build-core-worker.mjs",
            "scripts/build-rich-media.mjs",
            "scripts/check-rich-media.mjs",
            "package.json"
        )
    })
    inputs.files(fileTree(workspace.resolve("packages/mobile-core")) {
        include(
            "src/core-worker/**",
            "src/rich-media/**",
            "src/settings-contract.ts",
            "scripts/**",
            "tsconfig.worker.json",
            "tsconfig.rich-media.json"
        )
    })
    inputs.files(fileTree(workspace.resolve("packages/core")) {
        include("src/**", "env/**", "tsconfig.json", "package.json")
    })
    inputs.files(fileTree(workspace.resolve("packages/reader")) {
        include(
            "src/ui/mermaid-render.ts",
            "src/ui/svg-sanitize.ts",
            "src/ui/markdown-block-constants.ts",
            "src/shared/active-host.ts",
            "src/shared/cross-doc.ts",
            "tsconfig.json",
            "package.json"
        )
    })
    inputs.files(
        workspace.resolve("scripts/build-guards.js"),
        workspace.resolve("scripts/build-feedback.mjs"),
        workspace.resolve("scripts/build-notices.mjs"),
        workspace.resolve("vendor/notices"),
        workspace.resolve("vendor/material-symbols.LICENSE.txt"),
        workspace.resolve("vendor/maradona/LICENSE"),
        workspace.resolve("vendor/maradona/NOTICE"),
        file("src/main/resources/META-INF"),
        workspace.resolve("pnpm-lock.yaml"),
        workspace.resolve("tsconfig.json")
    )
    outputs.dir("src/main/assets")
}

apply(from = workspace.resolve("packages/mobile-ui/check-typography.gradle"))
val checkTypography = tasks.named("checkTypography") {
    val sources = fileTree("src/main/java/com/biliscript") {
        include("**/*.kt")
        exclude("android/ui/theme/BiliScriptTypography.kt")
    } + fileTree(mobileCoreKotlin) {
        include("**/*.kt")
    } + fileTree(mobileUi) {
        include("**/*.kt")
        exclude("com/biliscript/mobile/theme/BiliScriptTypography.kt")
    } + fileTree(mobileMaterial) {
        include("**/*.kt")
    } + fileTree(mobileRichMedia) {
        include("**/*.kt")
    }
    inputs.files(sources)
}

val syncSettingsSearchIndex = tasks.register<Exec>("syncSettingsSearchIndex") {
    val script = rootDir.parentFile.resolve("scripts/prepare-settings.mjs")
    inputs.files(
        script,
        workspace.resolve("packages/mobile-core/scripts/prepare-assets.mjs"),
        workspace.resolve("packages/core/src/settings/search-index.json"),
        workspace.resolve("packages/core/src/shared/reading-font.json"),
        workspace.resolve("packages/reader/assets/reading-font")
    )
    outputs.dir(settingsAssets)
    commandLine("node", script.absolutePath, settingsAssets.get().asFile.absolutePath)
}

tasks.named("preBuild") {
    dependsOn(syncSettingsSearchIndex, bundleAndroidAssets, checkTypography)
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    val lifecycleVersion = "2.11.1"
    implementation("androidx.lifecycle:lifecycle-runtime-compose:$lifecycleVersion")
    implementation("androidx.lifecycle:lifecycle-viewmodel-navigation3:$lifecycleVersion")
    val navigationVersion = "1.2.2"
    implementation("androidx.navigation3:navigation3-runtime:$navigationVersion")
    implementation("androidx.navigation3:navigation3-ui:$navigationVersion")
    implementation("androidx.window:window:1.5.1")
    implementation("androidx.core:core-ktx:1.20.0")
    val latexVersion = "1.9.1"
    implementation("io.github.huarangmeng:latex-renderer:$latexVersion")
    implementation("io.github.huarangmeng:latex-fonts-katex:$latexVersion")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("com.caverock:androidsvg-aar:1.4")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    implementation("io.github.dokar3:quickjs-kt:1.1.4")
    val coroutinesVersion = "1.11.0"
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:$coroutinesVersion")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:$coroutinesVersion")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("com.google.zxing:core:3.5.3")
    val cameraVersion = "1.7.0"
    implementation("androidx.camera:camera-camera2:$cameraVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraVersion")
    implementation("androidx.camera:camera-compose:$cameraVersion")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
