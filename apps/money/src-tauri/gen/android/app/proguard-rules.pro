# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# Found by Tauri by name (src-tauri/src/apk_update.rs), not referenced from code.
-keep class hr.money.app.ApkInstallPlugin { *; }
-keep class hr.money.app.InstallArgs { *; }
-keep class hr.money.app.MsalPlugin { *; }
-keep class hr.money.app.DrivePlugin { *; }
-keep class hr.money.app.DriveArgs { *; }
-keep class hr.money.app.GmailPlugin { *; }
-keep class hr.money.app.GmailArgs { *; }
-keep class hr.money.app.SecretsPlugin { *; }
-keep class hr.money.app.ThemePlugin { *; }
-keep class hr.money.app.BarsArgs { *; }
-keep class hr.money.app.SecretArgs { *; }
# MSAL and its dependencies (reflection, Gson models).
-keep class com.microsoft.identity.** { *; }
-dontwarn com.microsoft.identity.**
-dontwarn com.google.crypto.tink.**
-dontwarn edu.umd.cs.findbugs.annotations.**
-dontwarn io.opentelemetry.**
-dontwarn com.nimbusds.**
-keep class hr.money.app.OcrPlugin { *; }
-keep class hr.money.app.OcrArgs { *; }
# ML Kit creates its registrars by reflection. Its own rule keeps the classes but not their
# constructors, which AGP 9 (R8 strict keep rules) then removes: every photo fails, in release only.
-keep class * implements com.google.firebase.components.ComponentRegistrar { <init>(); }
