import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android") version "2.3.20"
}

val workspace = rootDir.resolve("../../..")
val appVersion = (JsonSlurper().parse(workspace.resolve("package.json")) as Map<*, *>)["version"] as String
val (major, minor, patch) = appVersion.split('.').map(String::toInt)

android {
    namespace = "com.biliscript.android"
    compileSdk = rootProject.extra["compileSdkVersion"] as Int

    defaultConfig {
        applicationId = "com.biliscript.android"
        minSdk = 29
        targetSdk = 35
        versionName = appVersion
        versionCode = major * 1_000_000 + minor * 1_000 + patch
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk {
            abiFilters += setOf("arm64-v8a", "x86_64")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

val bundleAndroidAssets by tasks.registering(Exec::class) {
    workingDir(rootDir.parentFile)
    if (System.getProperty("os.name").startsWith("Windows")) {
        commandLine("cmd", "/d", "/c", "pnpm", "build")
    } else {
        commandLine("pnpm", "build")
    }
    inputs.files(fileTree(rootDir.parentFile) {
        include("src/**", "scripts/**", "tsconfig*.json", "package.json", "capacitor.config.ts", "index.html", "style.d.ts")
    })
    inputs.files(fileTree(workspace.resolve("packages/core")) {
        include("src/**", "env/**", "tsconfig.json", "package.json")
    })
    inputs.files(fileTree(workspace.resolve("packages/reader")) {
        include("src/**", "tsconfig.json", "package.json")
    })
    inputs.files(workspace.resolve("pnpm-lock.yaml"), workspace.resolve("tsconfig.json"))
    outputs.dir("src/main/assets")
}

tasks.named("preBuild") {
    dependsOn(bundleAndroidAssets)
}

dependencies {
    implementation(project(":capacitor-android"))
    implementation("androidx.appcompat:appcompat:${rootProject.extra["androidxAppCompatVersion"]}")
    implementation("io.github.dokar3:quickjs-kt:1.0.5")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
