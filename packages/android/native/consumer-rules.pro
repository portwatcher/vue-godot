# Godot finds the plugin class and its methods by reflection.
-keep class org.vuegodot.android.VueGodotAndroidPlugin { *; }
# Android makes fragments again by their name.
-keep class org.vuegodot.android.Question { <init>(); }
