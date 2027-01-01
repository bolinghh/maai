package com.maai.reader.core

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class DiscoveredServer(
    val name: String,
    val host: String,
    val port: Int,
    val serverId: String,
) {
    val baseUrl: String get() = "http://$host:$port"
}

/**
 * Discovers Maai Windows Desktop LAN shares and NAS Docker `maai-server` instances
 * via Android's native NsdManager (`_maai._tcp.`).
 */
class LanDiscovery(context: Context) {
    private val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val _servers = MutableStateFlow<List<DiscoveredServer>>(emptyList())
    val servers: StateFlow<List<DiscoveredServer>> = _servers.asStateFlow()

    private var discoveryListener: NsdManager.DiscoveryListener? = null

    fun start() {
        if (discoveryListener != null) return
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                stop()
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                stop()
            }
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                @Suppress("DEPRECATION")
                nsd.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {}
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        val host = info.host?.hostAddress ?: return
                        val port = info.port
                        val id = info.attributes["id"]?.decodeToString() ?: "$host:$port"
                        val display = info.attributes["name"]?.decodeToString() ?: info.serviceName
                        val entry = DiscoveredServer(display, host, port, id)
                        _servers.value = (_servers.value.filterNot { it.serverId == id } + entry)
                    }
                })
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                _servers.value = _servers.value.filterNot { it.name == serviceInfo.serviceName }
            }
        }
        discoveryListener = listener
        nsd.discoverServices("_maai._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
    }

    fun stop() {
        discoveryListener?.let {
            runCatching { nsd.stopServiceDiscovery(it) }
        }
        discoveryListener = null
    }
}
