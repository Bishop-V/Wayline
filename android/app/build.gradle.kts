import com.android.build.api.variant.ApplicationAndroidComponentsExtension

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// The server the app talks to. Override with -PwaylineServer=https://example.org/wayline/
val waylineServer = providers.gradleProperty("waylineServer").getOrElse("https://phobos-station.uk/wayline/")

android {
    namespace = "io.github.bishop_v.wayline"
    compileSdk = 37

    defaultConfig {
        applicationId = "io.github.bishop_v.wayline"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "WAYLINE_SERVER", "\"" + waylineServer.replace("\"", "") + "\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // Reproducible builds for F-Droid: no Google dependency metadata block in the APK.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
}

/** Copies the web app's config/region.json and config/contributions.json into the app. */
abstract class SharedConfigTask : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val region: RegularFileProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val contributions: RegularFileProperty

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        val directory = output.get().asFile
        directory.mkdirs()
        region.get().asFile.copyTo(directory.resolve("region.json"), overwrite = true)
        contributions.get().asFile.copyTo(directory.resolve("contributions.json"), overwrite = true)
    }
}

val sharedConfig = tasks.register<SharedConfigTask>("copySharedConfig") {
    region.set(rootProject.layout.projectDirectory.file("../config/region.json"))
    contributions.set(rootProject.layout.projectDirectory.file("../config/contributions.json"))
}

extensions.getByType<ApplicationAndroidComponentsExtension>().onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(sharedConfig, SharedConfigTask::output)
}

dependencies {
    implementation(project(":core"))
    implementation(libs.maplibre.android)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)

    // The screenshot walk and the app checks (src/androidTest), run on an emulator by the app screenshots and
    // Android app tests workflows.
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.accessibility.test.framework)
    // The framework hands back Guava collections but doesn't put Guava on the compile path.
    androidTestImplementation(libs.guava)
    debugImplementation(libs.compose.ui.test.manifest)
}
