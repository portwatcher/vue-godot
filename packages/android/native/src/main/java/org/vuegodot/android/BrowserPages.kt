package org.vuegodot.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.customtabs.CustomTabsSession

/**
 * Web pages over the app: a Custom Tab, or the browser app when no browser
 * supports Custom Tabs. Reports when the app is in front again; a link that
 * brought it back is always reported first.
 *
 * The tab opens with a CustomTabsSession: the browser then knows which app
 * opened it and lets the page go back to that app without a tap.
 */
internal class BrowserPages(private val onEvent: (Map<String, Any>) -> Unit) {
    private val handler = Handler(Looper.getMainLooper())
    private var page = 0
    private var left = false
    private var resumed = false
    /** A page to open when the app is in front again. */
    private var waiting: (() -> Unit)? = null
    private var release: () -> Unit = {}

    fun open(activity: Activity, id: Int, url: String, toolbarColor: String) {
        waiting = null
        val uri = Uri.parse(url)
        val browser = CustomTabsClient.getPackageName(activity, null)
        if (browser == null) {
            launch(id) { activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
            return
        }
        withSession(activity, browser) { session ->
            Diagnostics.log { "custom tab ${if (session == null) "without" else "with"} a session" }
            launch(id) {
                val builder = CustomTabsIntent.Builder(session)
                if (toolbarColor.isNotEmpty()) {
                    val color = CustomTabColorSchemeParams.Builder().setToolbarColor(Color.parseColor(toolbarColor)).build()
                    builder.setDefaultColorSchemeParams(color)
                }
                val tab = builder.build()
                tab.intent.setPackage(browser)
                tab.launchUrl(activity, uri)
            }
        }
    }

    /**
     * Android starts no page while the user is elsewhere, and says nothing: the
     * page then opens when the user is back. The messages hold no address,
     * because a page address can carry a secret.
     */
    private fun launch(id: Int, start: () -> Unit) {
        if (!resumed) {
            waiting = { launch(id, start) }
            return
        }
        val problem = try {
            start()
            page = id
            left = false
            return
        } catch (_: ActivityNotFoundException) {
            "No app can open web pages."
        } catch (error: RuntimeException) {
            error.javaClass.simpleName
        }
        release()
        onEvent(mapOf("id" to id, "state" to "failed", "error" to problem))
    }

    /** Connect to the browser; go on without a session when it does not answer. */
    private fun withSession(activity: Activity, browser: String, next: (CustomTabsSession?) -> Unit) {
        release()
        val context: Context = activity.applicationContext
        var connecting = true
        val proceed = { session: CustomTabsSession? ->
            if (connecting) {
                connecting = false
                next(session)
            }
        }
        val connection = object : CustomTabsServiceConnection() {
            override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) =
                proceed(client.newSession(CustomTabsCallback()))

            override fun onServiceDisconnected(name: ComponentName) = Unit
        }
        val bound = CustomTabsClient.bindCustomTabsService(context, browser, connection)
        // Bound until the user is back: it also keeps the browser alive.
        release = {
            release = {}
            connecting = false
            context.unbindService(connection)
        }
        if (bound) handler.postDelayed({ proceed(null) }, SESSION_WAIT_MS) else proceed(null)
    }

    fun onPause() {
        resumed = false
        if (page != 0) left = true
    }

    fun onResume() {
        resumed = true
        waiting?.let {
            waiting = null
            return it()
        }
        if (page == 0 || !left) return
        onEvent(mapOf("id" to page, "state" to "returned"))
        page = 0
        left = false
        release()
    }

    private companion object {
        const val SESSION_WAIT_MS = 1500L
    }
}
