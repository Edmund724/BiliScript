import org.gradle.api.artifacts.component.ModuleComponentIdentifier

plugins {
    alias(libs.plugins.multiplatform)
    alias(libs.plugins.compose)
    alias(libs.plugins.compiler)
    alias(libs.plugins.serialization)
}

apply(from = "../../packages/mobile-ui/check-typography.gradle")
apply(from = "gradle/latex.gradle")

val checkTypography = tasks.named("checkTypography") {
    inputs.files(
        fileTree("src") {
            include("**/*.kt")
            exclude("ohosMain/kotlin/com/biliscript/harmony/HarmonyQuoteCard.kt")
        },
        fileTree("../../packages/mobile-core/src/commonMain/kotlin") { include("**/*.kt") },
        fileTree("../../packages/mobile-ui/src") {
            include("commonMain/kotlin/**/*.kt", "sampleMain/kotlin/**/*.kt", "richMediaMain/kotlin/**/*.kt", "skiaMain/kotlin/**/*.kt")
            exclude("commonMain/kotlin/com/biliscript/mobile/theme/BiliScriptTypography.kt")
        }
    )
}
tasks.matching { it.name.startsWith("compile") && it.name.contains("Kotlin") }.configureEach {
    dependsOn(checkTypography)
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
    inputs.dir("../../packages/mobile-core/replay")
    inputs.dir("../../packages/core/src")
    inputs.dir("../../packages/mobile-core/src/core-worker")
    inputs.dir("../../tests/fixtures/bilibili/bilingual-walkthrough")
    inputs.file("../../tests/fixtures/mobile-replay/stream.json")
    val raw = "arkui/entry/src/main/resources/rawfile"
    outputs.files("$raw/replay.js", "$raw/biliscript-core.js", "$raw/network.js")
    commandLine("node", "prepare-replay.mjs")
}

val emulatorOnly = providers.gradleProperty("harmonyEmulatorOnly").orNull?.toBooleanStrict() ?: false
val nativeTargets = buildMap {
    if (!emulatorOnly) put(kotlin.ohosArm64(), "arm64-v8a")
    put(kotlin.ohosX64(), "x86_64")
}

kotlin {
    nativeTargets.keys.forEach { target ->
        target.binaries.sharedLib {
            baseName = "kn"
            export(libs.export)
            linkerOpts("-lz", "-lrawfile.z", "-lohresmgr", "-lGLESv2")
        }
    }

    sourceSets {
        commonMain {
            kotlin.srcDir("../../packages/mobile-core/src/commonMain/kotlin")
            kotlin.srcDir("../../packages/mobile-ui/src/commonMain/kotlin")
            kotlin.srcDir("../../packages/mobile-ui/src/skiaMain/kotlin")
            kotlin.srcDir("../../vendor/maradona/src/commonMain/kotlin")
            kotlin.srcDir("../../packages/mobile-ui/src/sampleMain/kotlin")
            kotlin.srcDir("../../packages/mobile-ui/src/richMediaMain/kotlin")
            kotlin.srcDir(tasks.named("prepareLatexCommon"))
            dependencies {
                implementation(libs.compose.runtime)
                implementation(libs.compose.foundation)
                implementation(libs.compose.material3)
                implementation(libs.compose.ui)
                implementation(libs.coroutines)
                implementation(libs.serialization.json)
            }
        }
        val ohosMain = create("ohosMain") {
            dependsOn(commonMain.get())
            kotlin.srcDir("../../packages/mobile-core/src/protocolTest/kotlin")
            kotlin.srcDir("../../packages/mobile-core/src/replayMain/kotlin")
            kotlin.srcDir(prepareBilingualSample)
            kotlin.srcDir(tasks.named("prepareLatexSkia"))
            dependencies {
                api(libs.export)
            }
        }
        nativeTargets.keys.forEach { target ->
            target.compilations["main"].defaultSourceSet.dependsOn(ohosMain)
        }
    }
}

val prepareAssets = tasks.register<Exec>("prepareAssets") {
    val modules = providers.provider {
        nativeTargets.keys.flatMap { target ->
            configurations.getByName("${target.name}CompileKlibraries").incoming.resolutionResult.allComponents
                .mapNotNull { it.id as? ModuleComponentIdentifier }
                .map { "${it.group}:${it.module}:${it.version}" }
        }.toSortedSet().joinToString("\n")
    }
    inputs.property("modules", modules)
    inputs.files(
        "prepare-assets.mjs", "../../packages/mobile-core/scripts/prepare-assets.mjs",
        "../../packages/reader/assets/reading-font/MiSans-LICENSE.pdf",
        "../../packages/reader/assets/reading-font/sample-15.webp",
        "../../packages/reader/assets/reading-font/sample-20.webp",
        "../../assets/store/logo-300.png",
        "../../scripts/build-notices.mjs", "../../packages/core/package.json",
        "../../vendor/maradona/LICENSE", "../../vendor/maradona/NOTICE",
        "../../vendor/material-symbols.LICENSE.txt", "../../pnpm-lock.yaml",
        "../../apps/android/native/app/src/main/resources/META-INF/provider_icons_license.txt",
        "../../apps/android/native/app/src/main/resources/META-INF/compose_latex_license.txt"
    )
    inputs.dir("../../packages/core/src")
    inputs.dir("../../vendor/notices")
    val raw = "arkui/entry/src/main/resources/rawfile"
    outputs.files("$raw/about.json", "$raw/settings-search-index.json", "$raw/third-party-notices.txt", "$raw/logo.png")
    outputs.files("$raw/reading-font.json", "$raw/MiSans-LICENSE.pdf", "$raw/sample-15.webp", "$raw/sample-20.webp")
    doFirst { environment("BILISCRIPT_HARMONY_MODULES", modules.get()) }
    commandLine("node", "prepare-assets.mjs")
}

tasks.register("prepareHarmonyDebug") {
    group = "build"
    dependsOn(prepareReplay, prepareAssets, "prepareLatexFonts")
    val artifacts = mapOf(
        file("../../assets/store/logo-300.png") to file("arkui/AppScope/resources/base/media/biliscript.png")
    ).toMutableMap()
    nativeTargets.forEach { (target, abi) ->
        dependsOn("linkDebugShared${target.name.replaceFirstChar { it.uppercase() }}")
        val binaryDir = layout.buildDirectory.dir("bin/${target.name}/debugShared").get()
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
    if (emulatorOnly) args("--emulator")
}
