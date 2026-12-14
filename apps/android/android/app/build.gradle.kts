import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val workspace = rootDir.resolve("../../..")
val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String
val (major, minor, patch) = appVersion.split('.').map(String::toInt)

android {
    namespace = "com.biliscript.android"
    compileSdk = rootProject.extra["compileSdkVersion"] as Int
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = "com.biliscript.android"
        minSdk = 29
        targetSdk = 37
        versionName = appVersion
        versionCode = major * 1_000_000 + minor * 1_000 + patch
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk {
            abiFilters += setOf("arm64-v8a", "x86_64")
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
        workspace.resolve("tsconfig.json"),
        workspace.resolve("packages/reader/src/host/contracts.ts")
    )
    outputs.dir("src/main/assets")
}

tasks.named("preBuild") {
    dependsOn(bundleAndroidAssets)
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
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    implementation("io.github.dokar3:quickjs-kt:1.0.5")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.zxing:core:3.5.3")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
