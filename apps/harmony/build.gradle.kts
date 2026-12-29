plugins {
    alias(libs.plugins.multiplatform)
    alias(libs.plugins.compose)
    alias(libs.plugins.compiler)
}

val prepareBilingualSample = tasks.register<Exec>("prepareBilingualSample") {
    inputs.files("prepare.mjs", "../../packages/core/package.json", "../../pnpm-lock.yaml")
    inputs.dir("../../tests/fixtures/bilibili/bilingual-walkthrough")
    inputs.dir("../../packages/core/src")
    outputs.dir(layout.buildDirectory.dir("generated/bilingual"))
    commandLine("node", "prepare.mjs")
}

val prepareReplay = tasks.register<Exec>("prepareReplay") {
    inputs.files("prepare-replay.mjs", "../../pnpm-lock.yaml", "../../packages/core/package.json")
    inputs.files("../../packages/mobile-core/scripts/build-core-worker.mjs", "../../packages/mobile-core/scripts/prepare-replay.mjs")
    inputs.dir("replay")
    inputs.dir("../../packages/core/src")
    inputs.dir("../../packages/mobile-core/src/core-worker")
    inputs.dir("../../tests/fixtures/bilibili/bilingual-walkthrough")
    inputs.file("../../tests/fixtures/mobile-replay/stream.json")
    outputs.file("arkui/entry/src/main/resources/rawfile/replay.js")
    commandLine("node", "prepare-replay.mjs")
}

kotlin {
    val targets = listOf(ohosArm64(), ohosX64())
    targets.forEach { target ->
        target.binaries.sharedLib {
            baseName = "kn"
            export(libs.export)
            linkerOpts("-lz", "-lrawfile.z", "-lohresmgr", "-lGLESv2")
        }
    }

    sourceSets {
        commonMain {
            kotlin.srcDir("../../packages/mobile-ui/src/commonMain/kotlin")
            kotlin.srcDir("../../packages/mobile-ui/src/sampleMain/kotlin")
            dependencies {
                implementation(libs.compose.runtime)
                implementation(libs.compose.foundation)
                implementation(libs.compose.material3)
                implementation(libs.compose.ui)
                implementation(libs.coroutines)
            }
        }
        val ohosMain = create("ohosMain") {
            dependsOn(commonMain.get())
            kotlin.srcDir(prepareBilingualSample)
            dependencies {
                api(libs.export)
            }
        }
        targets.forEach { target ->
            target.compilations["main"].defaultSourceSet.dependsOn(ohosMain)
        }
    }
}

tasks.register("prepareHarmonyDebug") {
    group = "build"
    dependsOn(prepareReplay)
    val artifacts = mapOf(
        file("../../assets/store/logo-300.png") to file("arkui/AppScope/resources/base/media/biliscript.png")
    ).toMutableMap()
    mapOf("ohosArm64" to "arm64-v8a", "ohosX64" to "x86_64").forEach { (target, abi) ->
        dependsOn("linkDebugShared${target.replaceFirstChar { it.uppercase() }}")
        val binaryDir = layout.buildDirectory.dir("bin/$target/debugShared").get()
        artifacts[binaryDir.file("libkn.so").asFile] = file("arkui/entry/libs/$abi/libkn.so")
        artifacts[binaryDir.file("libkn_api.h").asFile] = file("arkui/entry/src/main/cpp/include/$abi/libkn_api.h")
    }
    inputs.files(artifacts.keys)
    outputs.files(artifacts.values)
    doLast {
        artifacts.forEach { (source, destination) -> source.copyTo(destination, overwrite = true) }
    }
}

tasks.register<Exec>("assembleUnsignedHap") {
    group = "build"
    dependsOn("prepareHarmonyDebug")
    commandLine("node", "build-hap.mjs", libs.versions.kotlin.get())
}
