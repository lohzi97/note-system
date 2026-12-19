fn main() {
    // The inlined "theme" plugin is defined in src/lib.rs; declaring it here generates its
    // allow/deny permissions (and the `theme:default` permission set) for capabilities.
    tauri_build::try_build(
        tauri_build::Attributes::new().plugin(
            "theme",
            tauri_build::InlinedPlugin::new()
                .commands(&["set_dark"])
                .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands),
        ),
    )
    .expect("failed to run tauri-build");
}
