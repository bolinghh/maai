use std::{
    fs,
    io::{self, Cursor, Write},
    path::PathBuf,
    sync::{mpsc, Arc, Barrier},
    time::Duration,
};

use image::{Rgba, RgbaImage};
use maai_core::{
    archive::{zip_reader::ConcurrentZip, BookSession},
    pipeline::{apply_unsharp_mask, probe_dimensions, DecodeRequest},
    scheduler::Priority,
    source::{materialize_to_file, MemorySource, RandomAccessRead},
    Core, CoreConfig, PageDeliveryOpts,
};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("maai-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn book(&self) -> (Arc<Core>, Arc<BookSession>) {
        let dir = self.0.join("pages");
        fs::create_dir(&dir).unwrap();
        pattern(97, 128).save(dir.join("1.png")).unwrap();
        let core = Core::open(CoreConfig::desktop_default(
            self.0.join("db"),
            self.0.join("cache"),
        ))
        .unwrap();
        let book = core.get_or_open_local_session("test", &dir).unwrap();
        (core, book)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn pattern(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        let v = (x * 47 + y * 89) as u8;
        Rgba([v, v.rotate_left(3), v.rotate_left(5), v ^ 123])
    })
}

#[test]
fn sharpening_matches_two_pass_integer_reference() {
    let input = pattern(31, 27);
    let lum = |x, y| {
        let [r, g, b, _] = input.get_pixel(x, y).0;
        (77 * r as i32 + 150 * g as i32 + 29 * b as i32) / 256
    };
    for r in 1i32..=3 {
        let mut actual = input.clone();
        apply_unsharp_mask(&mut actual, 0.65, r as u32, 5);
        let win = 2 * r + 1;
        for (x, y, px) in input.enumerate_pixels() {
            let mut sum = 0;
            for dy in -r..=r {
                let sy = (y as i32 + dy).clamp(0, 26) as u32;
                let row: i32 = (-r..=r)
                    .map(|dx| lum((x as i32 + dx).clamp(0, 30) as u32, sy))
                    .sum();
                sum += row / win;
            }
            let diff = lum(x, y) - sum / win;
            let mut expected = *px;
            if diff.abs() > 5 {
                let delta = (diff as f32 * 0.65).round() as i32;
                for c in &mut expected.0[..3] {
                    *c = (*c as i32 + delta).clamp(0, 255) as u8;
                }
            }
            assert_eq!(actual.get_pixel(x, y), &expected);
        }
    }
}

#[test]
fn different_height_quality_and_tile_options_do_not_share_output() {
    let temp = Scratch::new();
    let (core, book) = temp.book();
    let render = |h, quality, slice_index, format: &str| {
        core.render_page_for_delivery(
            &book,
            0,
            &PageDeliveryOpts {
                max_width: 96,
                max_height: h,
                quality,
                slice_index,
                format: format.into(),
                ..Default::default()
            },
        )
        .unwrap()
        .0
    };
    for fmt in ["jpeg", "png", "webp"] {
        assert_eq!(probe_dimensions(&render(64, 88, None, fmt)), Some((49, 64)));
        assert_eq!(probe_dimensions(&render(32, 88, None, fmt)), Some((24, 32)));
    }
    for tile in [None, Some(0)] {
        assert_ne!(render(64, 50, tile, "jpeg"), render(64, 95, tile, "jpeg"));
    }
}

#[test]
fn simultaneous_requests_reuse_one_render() {
    let temp = Scratch::new();
    let (core, book) = temp.book();
    for smart in [false, true] {
        let barrier = Barrier::new(6);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        core.render_page_for_delivery(
                            &book,
                            0,
                            &PageDeliveryOpts {
                                max_width: 48,
                                smart,
                                ..Default::default()
                            },
                        )
                        .unwrap()
                        .0
                    })
                })
                .collect();
            let pages: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
            assert!(pages.iter().all(|p| Arc::ptr_eq(p, &pages[0])));
        });
    }
}

#[test]
fn scheduler_distinguishes_spread_halves_and_texture_limits() {
    let temp = Scratch::new();
    let (core, book) = temp.book();
    let scheduler = &core.scheduler;
    let get = |split_half, max_dimension| {
        let (tx, rx) = mpsc::channel();
        scheduler.submit(
            book.clone(),
            0,
            DecodeRequest {
                split_half,
                max_dimension,
                ..Default::default()
            },
            Priority::Current,
            scheduler.current_generation(),
            move |r| tx.send(r).unwrap(),
        );
        rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap()
    };
    assert_eq!(get(Some(1), 8192).width, 48);
    assert_eq!(get(Some(2), 8192).width, 49);
    assert_eq!(get(Some(2), 64).height, 64);
    assert_eq!(get(None, 8192).width, 97);
}

#[test]
fn zip_stream_checks_actual_size_and_handles_large_compressed_input() {
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    writer
        .start_file(
            "1.png",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
    let mut n = 123u32;
    let data: Vec<_> = (0..180_000)
        .map(|_| {
            n = n.wrapping_mul(1664525).wrapping_add(1013904223);
            (n >> 24) as u8
        })
        .collect();
    writer.write_all(&data).unwrap();
    let archive = writer.finish().unwrap().into_inner();
    let zip = ConcurrentZip::open(Arc::new(MemorySource::new(archive)), None).unwrap();
    let mut entry = zip.entries()[0].clone();
    assert!(entry.compressed_size > 65536);
    assert_eq!(zip.read_entry(&entry).unwrap(), data);
    for size in [8, data.len() as u64 + 1, u64::MAX] {
        entry.uncompressed_size = size;
        assert!(zip.read_entry(&entry).is_err());
    }
}

#[test]
fn incomplete_download_never_replaces_cached_book() {
    struct Short;
    impl RandomAccessRead for Short {
        fn len(&self) -> u64 {
            100
        }
        fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
            MemorySource::new(vec![1; 10]).read_at(offset, buf)
        }
    }
    let temp = Scratch::new();
    let path = temp.0.join("book.7z");
    fs::write(&path, b"original").unwrap();
    assert!(materialize_to_file(&Short, &path).is_err());
    assert_eq!(fs::read(path).unwrap(), b"original");
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
}

#[cfg(feature = "remote-webdav")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn webdav_rejects_ignored_misaligned_and_incomplete_ranges() {
    use maai_core::remote::webdav::WebDavClient;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", server.local_addr().unwrap());
    // The final block is four bytes. Failed reads must not poison the cache.
    let task = tokio::spawn(async move {
        for (status, headers, body) in [
            ("200 OK", "Content-Length: 131076", ""),
            ("200 OK", "Content-Length: 4", "book"),
            (
                "206 Partial Content",
                "Content-Range: bytes 0-3/131076",
                "book",
            ),
            (
                "206 Partial Content",
                "Content-Range: bytes 131072-131075/131076",
                "en",
            ),
            (
                "206 Partial Content",
                "Content-Range: bytes 131072-131075/131076",
                "extra",
            ),
            (
                "206 Partial Content",
                "Content-Range: bytes 131072-131075/131076",
                "last",
            ),
        ] {
            let (mut conn, _) = server.accept().await.unwrap();
            let mut data = vec![0; 4096];
            let mut len = 0;
            while !data[..len].ends_with(b"\r\n\r\n") {
                let n = conn.read(&mut data[len..]).await.unwrap();
                assert_ne!(n, 0);
                len += n;
            }
            if !body.is_empty() {
                assert!(String::from_utf8_lossy(&data[..len])
                    .to_lowercase()
                    .contains("range: bytes=131072-131075"));
            }
            let reply =
                format!("HTTP/1.1 {status}\r\n{headers}\r\nConnection: close\r\n\r\n{body}");
            conn.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    let client = WebDavClient::new(&url, None, None).unwrap();
    let source = client.open_range_source("test.cbz").await.unwrap();
    for _ in 0..4 {
        assert!(source.read_vec_at(131072, 4).is_err());
    }
    assert_eq!(source.read_vec_at(131072, 4).unwrap(), b"last");
    task.await.unwrap();
    assert_eq!(source.read_vec_at(131073, 3).unwrap(), b"ast");
}

#[test]
fn jpeg_round_trip_and_oversize_headers() {
    use maai_core::pipeline::{decode_rgb, decode_rgba, transcode_viewport_fast};
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
        .encode(&[81; 31 * 25 * 3], 31, 25, image::ExtendedColorType::Rgb8)
        .unwrap();
    assert_eq!(decode_rgba(&jpeg).unwrap().dimensions(), (31, 25));
    let (thumb, _) = transcode_viewport_fast(&jpeg, 20, 20, 85).unwrap();
    assert_eq!(probe_dimensions(&thumb), Some((20, 16)));

    // Change only the SOF dimensions, without creating a massive test bitmap.
    let sof = jpeg.windows(2).position(|w| w == [0xff, 0xc0]).unwrap();
    jpeg[sof + 5..sof + 9].copy_from_slice(&[0x2e, 0xe0, 0x2e, 0xe0]);
    assert!(decode_rgb(&jpeg).is_err());
    assert!(decode_rgba(&jpeg).is_err());
}

#[test]
fn oversized_local_file_is_rejected_on_read() {
    let temp = Scratch::new();
    let (core, book) = temp.book();
    let file = fs::File::create(temp.0.join("pages/1.png")).unwrap();
    file.set_len(128 * 1024 * 1024 + 1).unwrap();
    assert!(book.read_page_bytes(0).is_err());
    assert!(core.cache.get_raw(&book.book_key, 0).is_none());
}

#[test]
fn concurrent_remote_reads_fetch_each_block_once() {
    use maai_core::source::BlockCachedSource;
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Counted(Arc<AtomicUsize>);
    impl RandomAccessRead for Counted {
        fn len(&self) -> u64 {
            5000
        }
        fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
            self.0.fetch_add(1, Ordering::Relaxed);
            std::thread::sleep(Duration::from_millis(10));
            buf.fill((offset / 4096) as u8);
            Ok(buf.len())
        }
    }
    let calls = Arc::new(AtomicUsize::new(0));
    let source = BlockCachedSource::new(Counted(calls.clone()), 4096, 32768);
    let barrier = Barrier::new(4);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                barrier.wait();
                assert_eq!(source.read_vec_at(4094, 4).unwrap(), [0, 0, 1, 1]);
            });
        }
    });
    assert_eq!(calls.load(Ordering::Relaxed), 2);
}

#[cfg(feature = "sevenz")]
#[test]
fn solid_7z_consumes_non_images_and_skips_unrelated_blocks() {
    use sevenz_rust::{SevenZArchiveEntry, SevenZWriter, SourceReader};
    let temp = Scratch::new();
    let path = temp.0.join("mixed.cb7");
    let mut writer = SevenZWriter::create(&path).unwrap();
    let entry = |name: &str| {
        let mut e = SevenZArchiveEntry::new();
        e.name = name.to_owned();
        e.has_stream = true;
        e
    };
    writer
        .push_archive_entry(entry("1.jpg"), Some(&b"other"[..]))
        .unwrap();
    let sources: Vec<_> = [b"metadata".as_slice(), b"page-two", b"page-three"]
        .into_iter()
        .map(SourceReader::new)
        .collect();
    writer
        .push_archive_entries(
            vec![entry("notes.txt"), entry("2.jpg"), entry("3.jpg")],
            sources.into(),
        )
        .unwrap();
    writer.finish().unwrap();

    let core = Core::open(CoreConfig::desktop_default(
        temp.0.join("db"),
        temp.0.join("cache"),
    ))
    .unwrap();
    let book = core.open_local_book(&path, None).unwrap();
    assert_eq!(book.page_count(), 3);
    assert_eq!(book.read_page_bytes(2).unwrap().as_ref(), b"page-three");
    assert!(core.cache.get_raw(&book.book_key, 0).is_none());
    assert_eq!(book.read_page_bytes(1).unwrap().as_ref(), b"page-two");
}
