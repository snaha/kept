fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=../macos/toolbar-hover.m");
        cc::Build::new()
            .file("../macos/toolbar-hover.m")
            .flag("-fobjc-arc")
            .compile("kept_hover");
    }
    #[cfg(all(target_os = "macos", feature = "high-refresh"))]
    {
        println!("cargo:rerun-if-changed=../macos/high-refresh.h");
        println!("cargo:rerun-if-changed=../macos/high-refresh.m");
        cc::Build::new()
            .file("../macos/high-refresh.m")
            .flag("-fobjc-arc")
            .compile("kept_refresh");
    }
    tauri_build::build()
}
