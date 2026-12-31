plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The filter engine and the filters are shared with the iPhone app: copied in at build time,
// never duplicated in the repo.
val sharedAssetsDir = layout.buildDirectory.dir("generated/sharedAssets").get().asFile
val copySharedAssets by tasks.registering(Copy::class) {
    from(rootProject.file("../SocialsDetox/Web/detox.js"))
    from(rootProject.file("../filters/filters.json"))
    from(rootProject.file("../SocialsDetox/Web/push-register.js"))
    from(rootProject.file("../SocialsDetox/Web/inbox-look.js"))
    into(sharedAssetsDir)
}

// CI passes these; a local build without them is signed with the debug key.
val keystorePath: String? = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() && file(it).exists() }
val keystorePassword: String? = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.filterNot { it.isWhitespace() }
val buildNumber = (System.getenv("BUILD_NUMBER") ?: "1").toIntOrNull() ?: 1

android {
    namespace = "com.yali.socialsdetox"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.yali.socialsdetox"
        minSdk = 26
        targetSdk = 35
        versionCode = buildNumber
        versionName = "1.0 ($buildNumber)"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (keystorePath != null && keystorePassword != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = "socials"
                keyPassword = keystorePassword
                storeType = "pkcs12"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    sourceSets["main"].assets.srcDir(sharedAssetsDir)

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }
}

tasks.named("preBuild") { dependsOn(copySharedAssets) }

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
