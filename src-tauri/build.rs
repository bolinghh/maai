fn main() {
    println!("cargo:rerun-if-env-changed=MANGAREADER_REQUIRE_BUNDLED_OCR");
    if std::env::var("MANGAREADER_REQUIRE_BUNDLED_OCR").as_deref() == Ok("1") {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist-desktop/ocr-runtime");
        for name in ["mangareader-ocr.exe", "runtime-manifest.json", "models/manifest.json"] {
            assert!(root.join(name).is_file(), "Missing bundled OCR component: {name}. Run npm run build:ocr.");
        }
    }
    tauri_build::build()
}
