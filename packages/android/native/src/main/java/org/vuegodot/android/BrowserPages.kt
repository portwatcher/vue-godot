package org.vuegodot.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent

/**
 * Web pages over the app: a Custom Tab, or the browser app when no browser
 * supports Custom Tabs. Reports when the app is in front again; a link that
 * brought it back is always reported first.
 */
internal class BrowserPages(private val onEvent: (Map<String, Any>) -> Unit) {
    private var page = 0
    private var left = false

    fun open(activity: Activity, id: Int, url: String, toolbarColor: String) {
        val uri = Uri.parse(url)
        val customTabs = CustomTabsClient.getPackageName(activity, null)
        try {
            if (customTabs != null) {
                val builder = CustomTabsIntent.Builder()
                if (toolbarColor.isNotEmpty()) {
                    val color = CustomTabColorSchemeParams.Builder().setToolbarColor(Color.parseColor(toolbarColor)).build()
                    builder.setDefaultColorSchemeParams(color)
                }
                val tab = builder.build()
                tab.intent.setPackage(customTabs)
                tab.launchUrl(activity, uri)
            } else {
                activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            }
            page = id
            left = false
        } catch (error: ActivityNotFoundException) {
            onEvent(mapOf("id" to id, "state" to "failed", "error" to "No app can open web pages."))
        } catch (error: RuntimeException) {
            onEvent(mapOf("id" to id, "state" to "failed", "error" to error.toString()))
        }
    }

    fun onPause() {
        if (page != 0) left = true
    }

    fun onResume() {
        if (page == 0 || !left) return
        onEvent(mapOf("id" to page, "state" to "returned"))
        page = 0
        left = false
    }
}
