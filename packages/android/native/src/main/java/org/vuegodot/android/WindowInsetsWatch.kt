package org.vuegodot.android

import android.app.Activity
import android.view.ViewTreeObserver
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.core.view.WindowInsetsControllerCompat

/**
 * System bars, display cutout and keyboard, in window pixels.
 *
 * Godot sets the insets listener and the insets animation callback of the
 * decor view and passes neither on, so this class only reads: a change makes
 * the window lay out again, and the values are compared before each draw. The
 * keyboard height here is the end value of its animation; Godot reports the
 * height of the current frame (DisplayServer.virtual_keyboard_get_height).
 */
internal class WindowInsetsWatch(private val activity: Activity, private val onChange: (Map<String, Any>) -> Unit) {
    private val decor = activity.window.decorView
    private var last: Map<String, Any> = emptyMap()
    private var bars: (() -> Unit)? = null

    init {
        decor.viewTreeObserver.addOnPreDrawListener(ViewTreeObserver.OnPreDrawListener {
            val now = read()
            if (now != last) {
                last = now
                onChange(now)
            }
            true
        })
    }

    fun read(): Map<String, Any> {
        val insets = ViewCompat.getRootWindowInsets(decor) ?: return emptyMap()
        val ime = Type.ime()
        return mapOf(
            "statusBar" to insets.getInsets(Type.statusBars()).top,
            "navigationBar" to insets.getInsets(Type.navigationBars()).bottom,
            "keyboard" to insets.getInsets(ime).bottom,
            "keyboardVisible" to insets.isVisible(ime),
        ) + edges("cutout", insets.getInsets(Type.displayCutout())) +
            edges("safe", insets.getInsets(Type.systemBars() or Type.displayCutout()))
    }

    private fun edges(name: String, value: Insets) = mapOf(
        "${name}Top" to value.top,
        "${name}Right" to value.right,
        "${name}Bottom" to value.bottom,
        "${name}Left" to value.left,
    )

    /** [style] is the look of the content behind the bars: icons get the opposite one. */
    fun setBars(style: String, navigationBar: Boolean) {
        bars = { applyBars(isLight = style == "light", navigationBar) }
        restoreBars()
    }

    /** Godot's activity sets the icons for its own start color each time it is in front again. */
    fun restoreBars() {
        bars?.invoke()
    }

    private fun applyBars(isLight: Boolean, navigationBar: Boolean) {
        val controller: WindowInsetsControllerCompat = WindowCompat.getInsetsController(activity.window, decor)
        controller.isAppearanceLightStatusBars = isLight
        controller.isAppearanceLightNavigationBars = isLight
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (navigationBar) controller.show(Type.navigationBars()) else controller.hide(Type.navigationBars())
    }
}
