fn main() {
    // App commands need a permission to be called; the hub page may call only notify and set_waiting.
    let manifest = tauri_build::AppManifest::new().commands(&["runner_status", "restart_runner", "open_hub", "open_hub_in_browser", "notify", "set_waiting"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("failed to run tauri-build");
}
