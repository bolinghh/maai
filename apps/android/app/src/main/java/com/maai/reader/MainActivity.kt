package com.maai.reader

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.maai.reader.core.LanDiscovery

class MainActivity : ComponentActivity() {
    private lateinit var lanDiscovery: LanDiscovery

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        lanDiscovery = LanDiscovery(this)
        lanDiscovery.start()

        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    background = Color(0xFF111214),
                    surface = Color(0xFF17191E),
                    primary = Color(0xFFD96B52),
                    onBackground = Color(0xFFF4F1EA),
                    onSurface = Color(0xFFF4F1EA),
                )
            ) {
                val discovered by lanDiscovery.servers.collectAsState()
                var activeTab by remember { mutableIntStateOf(0) }

                Scaffold(
                    bottomBar = {
                        NavigationBar(containerColor = Color(0xFF14161A)) {
                            NavigationBarItem(
                                selected = activeTab == 0,
                                onClick = { activeTab = 0 },
                                icon = { Text("书") },
                                label = { Text("本地书库") }
                            )
                            NavigationBarItem(
                                selected = activeTab == 1,
                                onClick = { activeTab = 1 },
                                icon = { Text("网") },
                                label = { Text("电脑 / NAS") }
                            )
                        }
                    }
                ) { padding ->
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(padding)
                            .padding(16.dp)
                    ) {
                        Text(
                            text = if (activeTab == 0) "Maai · 间合" else "局域网电脑 / NAS",
                            style = MaterialTheme.typography.headlineSmall,
                        )
                        Spacer(Modifier.height(12.dp))
                        if (activeTab == 1) {
                            Text(
                                text = "已自动发现的 Maai 电脑 / NAS 服务（mDNS）：",
                                style = MaterialTheme.typography.labelMedium,
                                color = Color(0xFF8F959E),
                            )
                            Spacer(Modifier.height(8.dp))
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(discovered) { srv ->
                                    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                                        Column(Modifier.padding(14.dp)) {
                                            Text(srv.name, style = MaterialTheme.typography.titleMedium)
                                            Text(
                                                srv.baseUrl,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = Color(0xFF7FD4A1),
                                            )
                                        }
                                    }
                                }
                            }
                        } else {
                            Text(
                                text = "通过 `scripts/build-android-ffi.ps1` 生成 libmaai_ffi.so 与 UniFFI Kotlin 绑定后，即可直接加载本地 SAF 与远端书库。",
                                style = MaterialTheme.typography.bodyMedium,
                                color = Color(0xFF8F959E),
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        lanDiscovery.stop()
        super.onDestroy()
    }
}
