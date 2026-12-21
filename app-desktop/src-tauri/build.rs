use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=MEMO_DESKTOP_DEV_URL");
    println!("cargo:rerun-if-env-changed=MEMO_MAC_WIDGET_BRIDGE_LIB_DIR");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        link_mac_widget_bridge();
    }

    tauri_build::build()
}

fn link_mac_widget_bridge() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let bridge_dir = manifest_dir.join("swift-bridge");
    let shared_dir = manifest_dir.join("../../shared-apple/MemoTodoWidgetCore");

    println!(
        "cargo:rerun-if-changed={}",
        bridge_dir.join("Package.swift").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        bridge_dir.join("MacWidgetBridge.swift").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        shared_dir.join("Package.swift").display()
    );
    for file in [
        "MemoTodoSnapshot.swift",
        "MemoTodoWidgetView.swift",
        "MemoTodoFetcher.swift",
    ] {
        println!(
            "cargo:rerun-if-changed={}",
            shared_dir
                .join("Sources/MemoTodoWidgetCore")
                .join(file)
                .display()
        );
    }

    let lib_dir = if let Ok(prebuilt) = env::var("MEMO_MAC_WIDGET_BRIDGE_LIB_DIR") {
        PathBuf::from(prebuilt)
    } else {
        build_swift_bridge(&bridge_dir)
    };

    assert!(
        lib_dir.join("libMacWidgetBridge.a").exists(),
        "libMacWidgetBridge.a not found in {}",
        lib_dir.display()
    );

    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    println!("cargo:rustc-link-lib=static=MacWidgetBridge");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=WebKit");
    println!("cargo:rustc-link-lib=framework=WidgetKit");

    if let Some(swift_lib_dir) = swift_toolchain_lib_dir() {
        println!("cargo:rustc-link-search=native={}", swift_lib_dir.display());
    }
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}

fn build_swift_bridge(bridge_dir: &Path) -> PathBuf {
    let profile = env::var("PROFILE").unwrap_or_else(|_| "debug".into());
    let swift_config = if profile == "release" {
        "release"
    } else {
        "debug"
    };
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let scratch_path = out_dir.join("swift-bridge-build");

    let status = Command::new("swift")
        .args([
            "build",
            "--package-path",
            bridge_dir.to_str().expect("utf-8 bridge path"),
            "-c",
            swift_config,
            "--scratch-path",
            scratch_path.to_str().expect("utf-8 scratch path"),
        ])
        .status()
        .expect("failed to execute swift build for MacWidgetBridge");
    assert!(
        status.success(),
        "swift build for MacWidgetBridge failed with status {status}"
    );

    let bin_path_output = Command::new("swift")
        .args([
            "build",
            "--package-path",
            bridge_dir.to_str().expect("utf-8 bridge path"),
            "-c",
            swift_config,
            "--scratch-path",
            scratch_path.to_str().expect("utf-8 scratch path"),
            "--show-bin-path",
        ])
        .output()
        .expect("failed to query swift build --show-bin-path");
    assert!(
        bin_path_output.status.success(),
        "swift build --show-bin-path failed"
    );
    PathBuf::from(
        String::from_utf8(bin_path_output.stdout)
            .expect("utf-8 bin path")
            .trim(),
    )
}

fn swift_toolchain_lib_dir() -> Option<PathBuf> {
    let output = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let swiftc = PathBuf::from(String::from_utf8(output.stdout).ok()?.trim());
    let dir = swiftc.parent()?.parent()?.join("lib/swift/macosx");
    dir.exists().then_some(dir)
}
