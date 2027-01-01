package com.maai.reader.core

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer

/**
 * Hardware-accelerated Android image & PDF decoder:
 * - Uses `ImageDecoder.ALLOCATOR_HARDWARE` so decoded bitmaps live in GPU memory (0 Java heap pressure).
 * - Scales down to target viewport width during decode (`setTargetSize`) to prevent OOM on 4K scans.
 * - Uses Android's built-in `PdfRenderer` for PDFs (zero extra native binary bloat).
 */
object HardwareDecoder {

    suspend fun decodeFileHardware(
        file: File,
        maxWidth: Int,
        maxHeight: Int = maxWidth * 4,
    ): Bitmap = withContext(Dispatchers.IO) {
        val source = ImageDecoder.createSource(file)
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_HARDWARE
            val w = info.size.width
            val h = info.size.height
            if (w > maxWidth || h > maxHeight) {
                val scale = minOf(
                    maxWidth.toFloat() / w.coerceAtLeast(1),
                    maxHeight.toFloat() / h.coerceAtLeast(1),
                )
                decoder.setTargetSize(
                    (w * scale).toInt().coerceAtLeast(1),
                    (h * scale).toInt().coerceAtLeast(1),
                )
            }
        }
    }

    suspend fun decodeBytesHardware(
        bytes: ByteArray,
        maxWidth: Int,
    ): Bitmap = withContext(Dispatchers.IO) {
        val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_HARDWARE
            val w = info.size.width
            val h = info.size.height
            if (w > maxWidth && w > 0) {
                val scale = maxWidth.toFloat() / w
                decoder.setTargetSize(maxWidth, (h * scale).toInt().coerceAtLeast(1))
            }
        }
    }

    /**
     * Detach a SAF `content://` URI into a raw POSIX fd for Rust `maai-core` (`BookSource::RawFd`).
     * Falls back to copying into app cache if the DocumentProvider returns a non-seekable pipe.
     */
    fun openSafAsFdOrCopy(context: Context, uri: Uri, cacheName: String): Pair<Int?, File?> {
        val pfd: ParcelFileDescriptor? = context.contentResolver.openFileDescriptor(uri, "r")
        if (pfd != null) {
            // Check seekability via statSize >= 0; pipes/streams report -1
            if (pfd.statSize >= 0) {
                return pfd.detachFd() to null
            }
            pfd.close()
        }
        val dest = File(context.cacheDir, "saf-$cacheName")
        context.contentResolver.openInputStream(uri)?.use { input ->
            dest.outputStream().use { output -> input.copyTo(output) }
        }
        return null to dest
    }

    /** Render a PDF page using Android's zero-bloat built-in `PdfRenderer`. */
    suspend fun renderPdfPage(
        pfd: ParcelFileDescriptor,
        pageIndex: Int,
        targetWidth: Int,
    ): Bitmap = withContext(Dispatchers.IO) {
        PdfRenderer(pfd).use { renderer ->
            renderer.openPage(pageIndex).use { page ->
                val scale = targetWidth.toFloat() / page.width.coerceAtLeast(1)
                val w = targetWidth
                val h = (page.height * scale).toInt().coerceAtLeast(1)
                val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                bmp
            }
        }
    }
}
