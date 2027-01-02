use crate::{
    archive::PageMeta,
    error::{MaaiError, Result},
    source::RandomAccessRead,
};

#[cfg(any(target_os = "windows", unix))]
mod imp {
    use std::{
        collections::HashMap,
        ffi::{c_char, c_double, c_int, c_ulong, c_void, CString},
        fs::File,
        io::Cursor,
        path::Path,
        ptr,
        sync::{Arc, OnceLock},
    };

    use image::codecs::jpeg::JpegEncoder;
    use parking_lot::Mutex;

    use super::*;

    type FpdfDocument = *mut c_void;
    type FpdfPage = *mut c_void;
    type FpdfBitmap = *mut c_void;
    type LibHandle = *mut c_void;

    const FPDF_BITMAP_BGRX: c_int = 3;
    const FPDF_ANNOT: c_int = 0x01;

    #[repr(C)]
    struct FpdfFileAccess {
        m_file_len: c_ulong,
        m_get_block: extern "C" fn(
            param: *mut c_void,
            position: c_ulong,
            p_buf: *mut u8,
            size: c_ulong,
        ) -> c_int,
        m_param: *mut c_void,
    }

    #[cfg(target_os = "windows")]
    mod dynlib {
        use std::{
            ffi::{c_char, c_void, CString},
            os::windows::ffi::OsStrExt,
            path::PathBuf,
        };

        use super::LibHandle;

        #[link(name = "kernel32")]
        extern "system" {
            fn LoadLibraryW(lp_lib_file_name: *const u16) -> LibHandle;
            fn GetProcAddress(h_module: LibHandle, lp_proc_name: *const c_char) -> *const c_void;
        }

        pub unsafe fn load_sym<T>(module: LibHandle, name: &str) -> std::result::Result<T, String> {
            let cname = CString::new(name).map_err(|_| format!("invalid symbol {name}"))?;
            let ptr = unsafe { GetProcAddress(module, cname.as_ptr()) };
            if ptr.is_null() {
                return Err(format!("pdfium.dll 缺少导出符号 {name}"));
            }
            Ok(unsafe { std::mem::transmute_copy(&ptr) })
        }

        fn candidate_paths() -> Vec<PathBuf> {
            let mut list = Vec::new();
            if let Ok(env_p) = std::env::var("MAAI_PDFIUM_PATH") {
                if !env_p.trim().is_empty() {
                    list.push(PathBuf::from(env_p));
                }
            }
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    list.push(dir.join("pdfium.dll"));
                    list.push(dir.join("bin").join("pdfium.dll"));
                }
            }
            if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                list.push(
                    PathBuf::from(local)
                        .join("MaaiReader")
                        .join("bin")
                        .join("pdfium.dll"),
                );
            }
            if let Ok(cwd) = std::env::current_dir() {
                list.push(cwd.join("runtime").join("win-x64").join("pdfium.dll"));
                list.push(cwd.join("pdfium.dll"));
            }
            list.push(PathBuf::from("pdfium.dll"));
            list
        }

        pub fn load_pdfium() -> std::result::Result<LibHandle, String> {
            for cand in candidate_paths() {
                if cand.as_os_str() != "pdfium.dll" && !cand.is_file() {
                    continue;
                }
                let wide: Vec<u16> = cand.as_os_str().encode_wide().chain(Some(0)).collect();
                let handle = unsafe { LoadLibraryW(wide.as_ptr()) };
                if !handle.is_null() {
                    return Ok(handle);
                }
            }
            Err(
                "未找到 pdfium.dll（请确保位于应用目录或 %LOCALAPPDATA%\\MaaiReader\\bin\\pdfium.dll）"
                    .into(),
            )
        }
    }

    #[cfg(unix)]
    mod dynlib {
        use std::{
            ffi::{c_char, c_int, c_void, CString},
            os::unix::ffi::OsStrExt,
            path::PathBuf,
        };

        use super::LibHandle;

        #[cfg(any(target_os = "macos", target_os = "ios"))]
        const RTLD_FLAGS: c_int = 0x1 | 0x4; // RTLD_LAZY | RTLD_LOCAL
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        const RTLD_FLAGS: c_int = 0x1; // RTLD_LAZY (RTLD_LOCAL == 0 on Linux/Android)

        #[cfg(target_os = "macos")]
        const LIB_NAME: &str = "libpdfium.dylib";
        #[cfg(not(target_os = "macos"))]
        const LIB_NAME: &str = "libpdfium.so";

        #[cfg_attr(any(target_os = "linux", target_os = "android"), link(name = "dl"))]
        extern "C" {
            fn dlopen(filename: *const c_char, flags: c_int) -> LibHandle;
            fn dlsym(handle: LibHandle, symbol: *const c_char) -> *const c_void;
        }

        pub unsafe fn load_sym<T>(module: LibHandle, name: &str) -> std::result::Result<T, String> {
            let cname = CString::new(name).map_err(|_| format!("invalid symbol {name}"))?;
            let ptr = unsafe { dlsym(module, cname.as_ptr()) };
            if ptr.is_null() {
                return Err(format!("{LIB_NAME} 缺少导出符号 {name}"));
            }
            Ok(unsafe { std::mem::transmute_copy(&ptr) })
        }

        fn candidate_paths() -> Vec<PathBuf> {
            let mut list = Vec::new();
            if let Ok(env_p) = std::env::var("MAAI_PDFIUM_PATH") {
                if !env_p.trim().is_empty() {
                    list.push(PathBuf::from(env_p));
                }
            }

            #[cfg(target_os = "android")]
            {
                // Android native linker resolves bundled APK lib/<abi>/libpdfium.so directly by soname.
                list.push(PathBuf::from(LIB_NAME));
            }

            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    #[cfg(target_os = "macos")]
                    {
                        // Standard macOS .app/Contents/Frameworks/libpdfium.dylib & Resources/
                        if let Some(contents) = dir.parent() {
                            list.push(contents.join("Frameworks").join(LIB_NAME));
                            list.push(contents.join("Resources").join(LIB_NAME));
                        }
                    }
                    list.push(dir.join(LIB_NAME));
                    list.push(dir.join("lib").join(LIB_NAME));
                }
            }

            #[cfg(target_os = "macos")]
            {
                if let Some(home) = std::env::var_os("HOME") {
                    list.push(
                        PathBuf::from(&home)
                            .join("Library")
                            .join("Application Support")
                            .join("MaaiReader")
                            .join("bin")
                            .join(LIB_NAME),
                    );
                }
                if let Ok(cwd) = std::env::current_dir() {
                    list.push(cwd.join("runtime").join("macos-arm64").join(LIB_NAME));
                    list.push(cwd.join("runtime").join("macos-x64").join(LIB_NAME));
                    list.push(cwd.join(LIB_NAME));
                }
                list.push(PathBuf::from("/opt/homebrew/lib").join(LIB_NAME));
                list.push(PathBuf::from("/usr/local/lib").join(LIB_NAME));
                list.push(PathBuf::from(LIB_NAME));
            }

            #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
            {
                if let Some(home) = std::env::var_os("HOME") {
                    list.push(
                        PathBuf::from(&home)
                            .join(".local")
                            .join("share")
                            .join("MaaiReader")
                            .join("bin")
                            .join(LIB_NAME),
                    );
                }
                if let Ok(cwd) = std::env::current_dir() {
                    list.push(cwd.join("runtime").join("linux-x64").join(LIB_NAME));
                    list.push(cwd.join(LIB_NAME));
                }
                list.push(PathBuf::from(LIB_NAME));
            }

            list
        }

        pub fn load_pdfium() -> std::result::Result<LibHandle, String> {
            for cand in candidate_paths() {
                let is_bare = cand.as_os_str() == LIB_NAME;
                if !is_bare && !cand.is_file() {
                    continue;
                }
                let Ok(cpath) = CString::new(cand.as_os_str().as_bytes()) else {
                    continue;
                };
                let handle = unsafe { dlopen(cpath.as_ptr(), RTLD_FLAGS) };
                if !handle.is_null() {
                    return Ok(handle);
                }
            }
            #[cfg(target_os = "macos")]
            return Err(
                "未找到 libpdfium.dylib（请将其放入应用 Frameworks 目录或 ~/Library/Application Support/MaaiReader/bin/libpdfium.dylib）"
                    .into(),
            );
            #[cfg(target_os = "android")]
            return Err("当前安装包未内置 libpdfium.so，暂无法本地渲染 PDF（可通过桌面端/NAS 局域网串流阅读）".into());
            #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
            return Err(
                "未找到 libpdfium.so（请设置 MAAI_PDFIUM_PATH 或将其放入应用目录）".into(),
            );
        }
    }

    struct PdfiumFns {
        init_library: unsafe extern "C" fn(),
        load_custom_document:
            unsafe extern "C" fn(*mut FpdfFileAccess, *const c_char) -> FpdfDocument,
        close_document: unsafe extern "C" fn(FpdfDocument),
        get_page_count: unsafe extern "C" fn(FpdfDocument) -> c_int,
        get_page_size_by_index:
            unsafe extern "C" fn(FpdfDocument, c_int, *mut c_double, *mut c_double) -> c_int,
        load_page: unsafe extern "C" fn(FpdfDocument, c_int) -> FpdfPage,
        close_page: unsafe extern "C" fn(FpdfPage),
        bitmap_create_ex:
            unsafe extern "C" fn(c_int, c_int, c_int, *mut c_void, c_int) -> FpdfBitmap,
        bitmap_fill_rect: unsafe extern "C" fn(FpdfBitmap, c_int, c_int, c_int, c_int, u32),
        render_page_bitmap:
            unsafe extern "C" fn(FpdfBitmap, FpdfPage, c_int, c_int, c_int, c_int, c_int, c_int),
        bitmap_destroy: unsafe extern "C" fn(FpdfBitmap),
        get_last_error: unsafe extern "C" fn() -> c_ulong,
    }

    // PDFium C API is single-threaded; serialize all calls cleanly through one global mutex.
    static PDFIUM: OnceLock<std::result::Result<Mutex<PdfiumFns>, String>> = OnceLock::new();

    fn pdfium() -> Result<&'static Mutex<PdfiumFns>> {
        let res = PDFIUM.get_or_init(|| {
            let module = dynlib::load_pdfium()?;
            let fns = unsafe {
                PdfiumFns {
                    init_library: dynlib::load_sym(module, "FPDF_InitLibrary")?,
                    load_custom_document: dynlib::load_sym(module, "FPDF_LoadCustomDocument")?,
                    close_document: dynlib::load_sym(module, "FPDF_CloseDocument")?,
                    get_page_count: dynlib::load_sym(module, "FPDF_GetPageCount")?,
                    get_page_size_by_index: dynlib::load_sym(module, "FPDF_GetPageSizeByIndex")?,
                    load_page: dynlib::load_sym(module, "FPDF_LoadPage")?,
                    close_page: dynlib::load_sym(module, "FPDF_ClosePage")?,
                    bitmap_create_ex: dynlib::load_sym(module, "FPDFBitmap_CreateEx")?,
                    bitmap_fill_rect: dynlib::load_sym(module, "FPDFBitmap_FillRect")?,
                    render_page_bitmap: dynlib::load_sym(module, "FPDF_RenderPageBitmap")?,
                    bitmap_destroy: dynlib::load_sym(module, "FPDFBitmap_Destroy")?,
                    get_last_error: dynlib::load_sym(module, "FPDF_GetLastError")?,
                }
            };
            unsafe { (fns.init_library)() };
            Ok(Mutex::new(fns))
        });
        res.as_ref().map_err(|e| MaaiError::Archive(e.clone()))
    }

    const PDF_SPARSE_BLOCK_SIZE: usize = 64 * 1024; // 64 KiB aligned chunks
    const PDF_SPARSE_MAX_BLOCKS: usize = 512; // 32 MiB hard RAM ceiling per open PDF

    enum PdfBacking {
        LocalFile(File),
        RandomAccess(Arc<dyn RandomAccessRead>),
    }

    impl PdfBacking {
        fn read_exact_at(&self, offset: u64, dst: &mut [u8]) -> std::io::Result<usize> {
            let mut done = 0usize;
            while done < dst.len() {
                let n = match self {
                    Self::LocalFile(f) => {
                        #[cfg(target_os = "windows")]
                        {
                            use std::os::windows::fs::FileExt;
                            f.seek_read(&mut dst[done..], offset + done as u64)?
                        }
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::FileExt;
                            f.read_at(&mut dst[done..], offset + done as u64)?
                        }
                    }
                    Self::RandomAccess(src) => src.read_at(offset + done as u64, &mut dst[done..])?,
                };
                if n == 0 {
                    break;
                }
                done += n;
            }
            Ok(done)
        }
    }

    struct SparseBlockEntry {
        data: Vec<u8>,
        last_used: u64,
    }

    /// Bounded sparse LRU block cache over a file handle or `RandomAccessRead`.
    /// Eliminates thousands of tiny syscalls on multi-GB PDFs while capping memory at 32 MiB
    /// and pinning header (block 0) + trailer (last 2 blocks) so xref lookups stay hot.
    struct SparsePdfReader {
        backing: PdfBacking,
        file_len: u64,
        last_block: u64,
        cache: Mutex<SparseBlockState>,
    }

    struct SparseBlockState {
        blocks: HashMap<u64, SparseBlockEntry>,
        tick: u64,
    }

    impl SparsePdfReader {
        fn new(backing: PdfBacking, file_len: u64) -> Self {
            let last_block = file_len.saturating_sub(1) / PDF_SPARSE_BLOCK_SIZE as u64;
            Self {
                backing,
                file_len,
                last_block,
                cache: Mutex::new(SparseBlockState {
                    blocks: HashMap::with_capacity(64),
                    tick: 0,
                }),
            }
        }

        fn is_pinned(&self, block_idx: u64) -> bool {
            block_idx == 0 || block_idx + 1 >= self.last_block
        }

        fn read_range(&self, position: u64, dst: &mut [u8]) -> bool {
            if dst.is_empty() {
                return true;
            }
            if position.saturating_add(dst.len() as u64) > self.file_len {
                return false;
            }
            let bs = PDF_SPARSE_BLOCK_SIZE as u64;
            let mut copied = 0usize;
            while copied < dst.len() {
                let cur_pos = position + copied as u64;
                let block_idx = cur_pos / bs;
                let in_block = (cur_pos % bs) as usize;
                let want = (dst.len() - copied).min(PDF_SPARSE_BLOCK_SIZE - in_block);

                // Fast path: cache hit
                {
                    let mut st = self.cache.lock();
                    st.tick += 1;
                    let tick = st.tick;
                    if let Some(entry) = st.blocks.get_mut(&block_idx) {
                        entry.last_used = tick;
                        if in_block + want <= entry.data.len() {
                            dst[copied..copied + want]
                                .copy_from_slice(&entry.data[in_block..in_block + want]);
                            copied += want;
                            continue;
                        }
                    }
                }

                // Cache miss: read aligned 64 KiB block outside lock
                let block_start = block_idx * bs;
                let block_len = (self.file_len - block_start).min(bs) as usize;
                let mut buf = vec![0u8; block_len];
                let Ok(read_n) = self.backing.read_exact_at(block_start, &mut buf) else {
                    return false;
                };
                if read_n < in_block + want {
                    return false;
                }
                buf.truncate(read_n);
                dst[copied..copied + want].copy_from_slice(&buf[in_block..in_block + want]);
                copied += want;

                let mut st = self.cache.lock();
                st.tick += 1;
                let tick = st.tick;
                if st.blocks.len() >= PDF_SPARSE_MAX_BLOCKS {
                    if let Some((&evict_key, _)) = st
                        .blocks
                        .iter()
                        .filter(|(&k, _)| !self.is_pinned(k))
                        .min_by_key(|(_, v)| v.last_used)
                    {
                        st.blocks.remove(&evict_key);
                    }
                }
                st.blocks.insert(
                    block_idx,
                    SparseBlockEntry {
                        data: buf,
                        last_used: tick,
                    },
                );
            }
            true
        }
    }

    extern "C" fn file_get_block(
        param: *mut c_void,
        position: c_ulong,
        p_buf: *mut u8,
        size: c_ulong,
    ) -> c_int {
        if param.is_null() || p_buf.is_null() {
            return 0;
        }
        let reader = unsafe { &*(param as *const SparsePdfReader) };
        let total = size as usize;
        if total == 0 {
            return 1;
        }
        let dst = unsafe { std::slice::from_raw_parts_mut(p_buf, total) };
        if reader.read_range(position as u64, dst) {
            1
        } else {
            0
        }
    }

    /// Streaming, low-memory PDFium document handle (`FPDF_LoadCustomDocument`) backed by a
    /// bounded 32 MiB sparse LRU block cache. Never loads entire multi-GB PDFs into RAM.
    pub struct PdfEngine {
        doc: FpdfDocument,
        // Kept alive in exact drop order: `doc` is closed in `Drop` BEFORE these are freed.
        _file_access: Box<FpdfFileAccess>,
        _reader: Box<SparsePdfReader>,
    }

    // SAFETY: Every access to `doc` is strictly serialized by the global `PDFIUM` mutex.
    unsafe impl Send for PdfEngine {}
    unsafe impl Sync for PdfEngine {}

    impl Drop for PdfEngine {
        fn drop(&mut self) {
            if !self.doc.is_null() {
                if let Ok(lock) = pdfium() {
                    let fns = lock.lock();
                    unsafe { (fns.close_document)(self.doc) };
                }
                self.doc = ptr::null_mut();
            }
        }
    }

    impl PdfEngine {
        pub fn open(path: &Path, password: Option<String>) -> Result<(Self, Vec<PageMeta>)> {
            let file = File::open(path)
                .map_err(|e| MaaiError::Archive(format!("无法打开 PDF 文件: {e}")))?;
            let file_len = file
                .metadata()
                .map_err(|e| MaaiError::Archive(format!("无法读取 PDF 文件大小: {e}")))?
                .len();
            Self::open_backing(PdfBacking::LocalFile(file), file_len, password)
        }

        pub fn open_random_access(
            source: Arc<dyn RandomAccessRead>,
            password: Option<String>,
        ) -> Result<(Self, Vec<PageMeta>)> {
            let file_len = source.len();
            Self::open_backing(PdfBacking::RandomAccess(source), file_len, password)
        }

        fn open_backing(
            backing: PdfBacking,
            file_len: u64,
            password: Option<String>,
        ) -> Result<(Self, Vec<PageMeta>)> {
            if file_len == 0 || file_len > u32::MAX as u64 {
                return Err(MaaiError::Archive("PDF 文件为空或超出 4 GiB 限制".into()));
            }

            let mut reader_box = Box::new(SparsePdfReader::new(backing, file_len));
            let reader_ptr = (&mut *reader_box as *mut SparsePdfReader) as *mut c_void;
            let mut access_box = Box::new(FpdfFileAccess {
                m_file_len: file_len as c_ulong,
                m_get_block: file_get_block,
                m_param: reader_ptr,
            });

            let c_pass = password
                .as_deref()
                .filter(|s| !s.is_empty())
                .and_then(|s| CString::new(s).ok());
            let pass_ptr = c_pass.as_ref().map_or(ptr::null(), |c| c.as_ptr());

            let lock = pdfium()?;
            let fns = lock.lock();

            let doc = unsafe { (fns.load_custom_document)(&mut *access_box, pass_ptr) };
            if doc.is_null() {
                let code = unsafe { (fns.get_last_error)() };
                let msg = match code {
                    4 => "PDF 受密码保护或密码错误",
                    3 => "PDF 文件格式损坏",
                    _ => "PDF 解析失败",
                };
                return Err(MaaiError::Archive(format!("{msg} (PDFium error {code})")));
            }

            let count = unsafe { (fns.get_page_count)(doc) }.max(0) as usize;
            let mut pages = Vec::with_capacity(count);
            for i in 0..count {
                let mut w: c_double = 0.0;
                let mut h: c_double = 0.0;
                let ok = unsafe { (fns.get_page_size_by_index)(doc, i as c_int, &mut w, &mut h) };
                let (pw, ph) = if ok != 0 && w > 0.0 && h > 0.0 {
                    (
                        Some(w.round().max(1.0) as u32),
                        Some(h.round().max(1.0) as u32),
                    )
                } else {
                    (None, None)
                };
                pages.push(PageMeta {
                    index: i,
                    name: format!("page-{:04}.jpg", i + 1),
                    mime: "image/jpeg".to_string(),
                    size: 0,
                    width: pw,
                    height: ph,
                });
            }

            Ok((
                Self {
                    doc,
                    _file_access: access_box,
                    _reader: reader_box,
                },
                pages,
            ))
        }

        pub fn render_page(&self, index: usize, max_edge: u32) -> Result<Vec<u8>> {
            let (dest_w, dest_h, bgrx) = {
                let lock = pdfium()?;
                let fns = lock.lock();

                let mut w: c_double = 0.0;
                let mut h: c_double = 0.0;
                let ok = unsafe {
                    (fns.get_page_size_by_index)(self.doc, index as c_int, &mut w, &mut h)
                };
                if ok == 0 || w <= 0.0 || h <= 0.0 {
                    w = 595.0;
                    h = 842.0;
                }

                let long_side = w.max(h).max(1.0);
                let scale = (max_edge as f64 / long_side).clamp(1.2, 2.6);
                let dest_w = ((w * scale).round() as i32).clamp(64, 2800);
                let dest_h = ((h * scale).round() as i32).clamp(64, 2800);
                let stride = dest_w * 4;

                let page = unsafe { (fns.load_page)(self.doc, index as c_int) };
                if page.is_null() {
                    return Err(MaaiError::Archive(format!(
                        "无法加载 PDF 第 {} 页",
                        index + 1
                    )));
                }

                let mut bgrx = vec![255u8; (stride as usize) * (dest_h as usize)];
                let bitmap = unsafe {
                    (fns.bitmap_create_ex)(
                        dest_w,
                        dest_h,
                        FPDF_BITMAP_BGRX,
                        bgrx.as_mut_ptr() as *mut c_void,
                        stride,
                    )
                };
                if bitmap.is_null() {
                    unsafe { (fns.close_page)(page) };
                    return Err(MaaiError::Decode("PDFium 位图创建失败".into()));
                }

                unsafe {
                    (fns.bitmap_fill_rect)(bitmap, 0, 0, dest_w, dest_h, 0xFFFF_FFFF);
                    (fns.render_page_bitmap)(bitmap, page, 0, 0, dest_w, dest_h, 0, FPDF_ANNOT);
                    (fns.bitmap_destroy)(bitmap);
                    (fns.close_page)(page);
                }

                (dest_w as u32, dest_h as u32, bgrx)
            };

            // Convert BGRx -> tightly packed RGB outside PDFium lock, then encode crisp compact JPEG
            let px_count = (dest_w as usize) * (dest_h as usize);
            let mut rgb = Vec::with_capacity(px_count * 3);
            for chunk in bgrx.chunks_exact(4) {
                rgb.push(chunk[2]); // R
                rgb.push(chunk[1]); // G
                rgb.push(chunk[0]); // B
            }
            drop(bgrx);

            let mut out = Cursor::new(Vec::with_capacity(128 * 1024));
            let mut enc = JpegEncoder::new_with_quality(&mut out, 88);
            enc.encode(&rgb, dest_w, dest_h, image::ExtendedColorType::Rgb8)
                .map_err(|e| MaaiError::Decode(format!("PDF 页面 JPEG 编码失败: {e}")))?;
            Ok(out.into_inner())
        }
    }
}

#[cfg(not(any(target_os = "windows", unix)))]
mod imp {
    use std::{path::Path, sync::Arc};
    use super::*;

    pub struct PdfEngine;

    impl PdfEngine {
        pub fn open(_path: &Path, _password: Option<String>) -> Result<(Self, Vec<PageMeta>)> {
            Err(MaaiError::Unsupported(
                "当前平台暂不支持本地 PDF 渲染".into(),
            ))
        }

        pub fn open_random_access(
            _source: Arc<dyn RandomAccessRead>,
            _password: Option<String>,
        ) -> Result<(Self, Vec<PageMeta>)> {
            Err(MaaiError::Unsupported(
                "当前平台暂不支持本地 PDF 渲染".into(),
            ))
        }

        pub fn render_page(&self, _index: usize, _max_edge: u32) -> Result<Vec<u8>> {
            Err(MaaiError::Unsupported("当前平台未加载 PDFium".into()))
        }
    }
}

pub use imp::PdfEngine;
