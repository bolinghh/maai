use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
        // `unrar_sys` unconditionally emits `-lpthread` on Unix, but Android Bionic merges
        // pthread into `libc` and ships no `libpthread`. Provide an empty static archive so
        // `ld.lld` satisfies `-lpthread` while resolving pthread symbols from `libc`.
        let stub = out_dir.join("libpthread.a");
        fs::write(&stub, b"!<arch>\n").expect("failed to write empty libpthread.a stub");
        println!("cargo:rustc-link-search=native={}", out_dir.display());

        // `unrar_sys` builds C++ sources with `.cpp_link_stdlib(None)` and `-stdlib=libc++`.
        // Link Android NDK's static libc++ + libc++abi after rlibs so no `libc++_shared.so` is needed.
        println!("cargo:rustc-link-lib=c++_static");
        println!("cargo:rustc-link-lib=c++abi");
    }
}
