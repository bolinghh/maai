package com.maai.reader.ui.reader

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Native Compose Manga Reader supporting:
 * - Paged mode (`HorizontalPager`, RTL/LTR, pinch-zoom, double-tap zoom, tap zones)
 * - Webtoon vertical mode (`LazyColumn`, seamless continuous scroll)
 * - Hardware-decoded bitmaps loaded lazily per visible page
 */
@Composable
fun ReaderScreen(
    title: String,
    pageCount: Int,
    initialPage: Int,
    rtl: Boolean,
    webtoonMode: Boolean,
    loadPage: suspend (Int) -> Bitmap?,
    onPageChanged: (Int) -> Unit,
    onToggleMode: () -> Unit,
    onBack: () -> Unit,
) {
    var showOverlay by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF111214))
    ) {
        if (webtoonMode) {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                items(pageCount, key = { it }) { idx ->
                    var bmp by remember(idx) { mutableStateOf<Bitmap?>(null) }
                    LaunchedEffect(idx) {
                        bmp = loadPage(idx)
                        onPageChanged(idx)
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 420.dp)
                            .pointerInput(Unit) {
                                detectTapGestures(onTap = { showOverlay = !showOverlay })
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        bmp?.let {
                            Image(
                                bitmap = it.asImageBitmap(),
                                contentDescription = "Page ${idx + 1}",
                                modifier = Modifier.fillMaxWidth(),
                                contentScale = ContentScale.FillWidth,
                            )
                        } ?: CircularProgressIndicator(color = Color(0xFFD96B52))
                    }
                }
            }
        } else {
            val pagerState = rememberPagerState(
                initialPage = initialPage.coerceIn(0, (pageCount - 1).coerceAtLeast(0)),
                pageCount = { pageCount },
            )
            LaunchedEffect(pagerState.currentPage) {
                onPageChanged(pagerState.currentPage)
            }

            HorizontalPager(
                state = pagerState,
                reverseLayout = rtl,
                beyondViewportPageCount = 2,
                modifier = Modifier.fillMaxSize(),
            ) { page ->
                var bmp by remember(page) { mutableStateOf<Bitmap?>(null) }
                var scale by remember(page) { mutableFloatStateOf(1f) }
                var offsetX by remember(page) { mutableFloatStateOf(0f) }
                var offsetY by remember(page) { mutableFloatStateOf(0f) }

                LaunchedEffect(page) {
                    bmp = loadPage(page)
                }

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .pointerInput(page) {
                            detectTransformGestures { _, pan, zoom, _ ->
                                val nextScale = (scale * zoom).coerceIn(1f, 4f)
                                scale = nextScale
                                if (nextScale > 1.01f) {
                                    offsetX += pan.x
                                    offsetY += pan.y
                                } else {
                                    offsetX = 0f
                                    offsetY = 0f
                                }
                            }
                        }
                        .pointerInput(page) {
                            detectTapGestures(
                                onDoubleTap = {
                                    if (scale > 1.1f) {
                                        scale = 1f; offsetX = 0f; offsetY = 0f
                                    } else {
                                        scale = 2.2f
                                    }
                                },
                                onTap = { pos ->
                                    val w = size.width.toFloat()
                                    when {
                                        pos.x < w * 0.25f -> scope.launch {
                                            val target = if (rtl) page + 1 else page - 1
                                            if (target in 0 until pageCount) pagerState.animateScrollToPage(target)
                                        }
                                        pos.x > w * 0.75f -> scope.launch {
                                            val target = if (rtl) page - 1 else page + 1
                                            if (target in 0 until pageCount) pagerState.animateScrollToPage(target)
                                        }
                                        else -> showOverlay = !showOverlay
                                    }
                                }
                            )
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    bmp?.let {
                        Image(
                            bitmap = it.asImageBitmap(),
                            contentDescription = "Page ${page + 1}",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer(
                                    scaleX = scale,
                                    scaleY = scale,
                                    translationX = offsetX,
                                    translationY = offsetY,
                                ),
                        )
                    } ?: CircularProgressIndicator(color = Color(0xFFD96B52))
                }
            }
        }

        if (showOverlay) {
            Surface(
                color = Color(0xDD14161A),
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .statusBarsPadding(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    TextButton(onClick = onBack) { Text("← 返回", color = Color(0xFFF4F1EA)) }
                    Text(title, color = Color(0xFFF4F1EA), maxLines = 1, modifier = Modifier.weight(1f))
                    TextButton(onClick = onToggleMode) {
                        Text(if (webtoonMode) "条漫" else "翻页", color = Color(0xFFD96B52))
                    }
                }
            }
        }
    }
}
