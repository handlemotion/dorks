fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "server_status",
            "restart_server",
            "open_data_dir",
            "open_url",
            "copy_text",
            "set_window_mode",
            "set_window_theme",
            "update_status",
            "install_update",
            "take_open_route",
        ])),
    )
    .expect("failed to run tauri-build");
}
