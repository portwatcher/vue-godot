package org.vuegodot.android

import android.annotation.SuppressLint
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities

/** The default network. Needs ACCESS_NETWORK_STATE (project setting services/network_state). */
@SuppressLint("MissingPermission")
internal class NetworkWatch(context: Context, private val onChange: (Map<String, Any>) -> Unit) {
    private val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private var watching = false
    private var last: Map<String, Any> = emptyMap()

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = report(describe(capabilities))
        override fun onLost(network: Network) = report(describe(null))
    }

    fun read(): Map<String, Any> = describe(manager.activeNetwork?.let(manager::getNetworkCapabilities))

    fun watch(on: Boolean) {
        if (on == watching) return
        watching = on
        if (on) {
            last = read()
            manager.registerDefaultNetworkCallback(callback)
        } else {
            manager.unregisterNetworkCallback(callback)
        }
    }

    private fun report(now: Map<String, Any>) {
        if (now == last) return
        last = now
        onChange(now)
    }

    // "validated" is a probe of the phone's maker. Where its server cannot be
    // reached the internet can still work, so it does not decide "online".
    private fun describe(capabilities: NetworkCapabilities?): Map<String, Any> = mapOf(
        "online" to (capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true),
        "validated" to (capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true),
        "metered" to (capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == false),
        "network" to when {
            capabilities == null -> "none"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "other"
        },
    )
}
