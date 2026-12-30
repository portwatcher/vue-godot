# Godot finds the plugin class and its methods by reflection.
-keep class org.vuegodot.android.VueGodotAndroidPlugin { *; }
# Android makes fragments again by their name.
-keep class org.vuegodot.android.Question { <init>(); }
# Libraries that an app has only with the service that needs them.
-dontwarn androidx.media3.**
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
