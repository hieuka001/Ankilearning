fn main() {
    // Declare the app's own command so a capability can grant it to the
    // remote web origin (the live site the shell displays). Without this,
    // Tauri's ACL can reject `invoke('start_google_signin')` from the
    // remote page, which is exactly the failure seen on a real Android
    // phone on 2027-01-01 (emulator WebView let it through).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["start_google_signin"])),
    )
    .expect("failed to run tauri-build");
}
