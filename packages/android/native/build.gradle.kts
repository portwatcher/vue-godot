// Builds the add-on's AAR. The Android and Kotlin plugin versions are the ones
// of the Godot 4.8 Android build template.
plugins {
    id("com.android.library") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "2.1.21"
}

// The add-on's plugin.cfg holds the version.
val addonVersion: String = file("../addon/vuegodot_android/plugin.cfg").readLines()
    .first { it.startsWith("version=") }
    .substringAfter('"').substringBefore('"')

android {
    namespace = "org.vuegodot.android"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
        buildConfigField("String", "ADDON_VERSION", "\"$addonVersion\"")
        consumerProguardFiles("consumer-rules.pro")
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    // An AAR file carries no dependencies. Godot, core and fragment come from
    // the app's build template; the export plugin adds browser.
    compileOnly("org.godotengine:godot:4.8.0.stable")
    // The same libraries as in addon/vuegodot_android/plugin.gd. Core 1.9 and newer
    // add a permission of their own to every app.
    implementation("androidx.core:core:1.8.0")
    implementation("androidx.fragment:fragment:1.8.6")
    implementation("androidx.browser:browser:1.8.0")
    // Only the apps that turn on videos get it.
    compileOnly("androidx.media3:media3-exoplayer:1.9.0")
    compileOnly("androidx.media3:media3-exoplayer-hls:1.9.0")
    // Only the apps that turn on push get it.
    compileOnly("com.google.firebase:firebase-messaging:25.0.1")
    testImplementation("junit:junit:4.13.2")
}
