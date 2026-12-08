mod commands;
mod db;

use tauri::{LogicalSize, Manager};

/// Detect the current git branch by running `git branch --show-current`
/// from the process working directory. Returns `None` when not in a git
/// repo or when in detached-HEAD state (e.g. a packaged app launched from
/// Finder where CWD is not inside a repo).
fn detect_git_branch() -> Option<String> {
    let output = std::process::Command::new("git")
        .args(["branch", "--show-current"])
        .output()
        .ok()?;
    if output.status.success() {
        let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if branch.is_empty() { None } else { Some(branch) }
    } else {
        None
    }
}

/// GUI apps launched from Finder inherit only a minimal PATH, so the Tauri
/// shell plugin can't find CLIs installed under ~/.local/bin, Homebrew, npm,
/// etc. Resolve the user's real login-shell PATH once and merge it into the
/// process environment so allow-listed probes (claude, codex, ...) resolve.
fn ensure_shell_path() {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    if let Ok(output) = std::process::Command::new(&shell)
        .args(["-lc", "printf %s \"$PATH\""])
        .output()
    {
        if output.status.success() {
            let login_path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !login_path.is_empty() {
                let current = std::env::var("PATH").unwrap_or_default();
                let mut seen = std::collections::HashSet::new();
                let merged: Vec<String> = login_path
                    .split(':')
                    .chain(current.split(':'))
                    .filter(|p| !p.is_empty() && seen.insert(p.to_string()))
                    .map(|p| p.to_string())
                    .collect();
                std::env::set_var("PATH", merged.join(":"));
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_shell_path();
    let data_dir = dirs::home_dir()
        .expect("No home directory")
        .join(".harness-kit");
    let database = db::init(&data_dir).expect("Failed to init database");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second instance was launched — focus the existing window instead.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(database)
        .manage(commands::surface_write::CommittedTransactions::default())
        .invoke_handler(tauri::generate_handler![
            // Plugins
            commands::plugins::list_installed_plugins,
            commands::plugins::list_marketplaces,
            commands::plugins::check_plugin_updates,
            commands::plugins::uninstall_plugin,
            // Plugin Explorer
            commands::plugin_explorer::read_plugin_tree,
            commands::plugin_explorer::read_plugin_file,
            commands::plugin_explorer::write_plugin_file,
            commands::plugin_explorer::import_plugin_from_path,
            commands::plugin_explorer::import_plugin_from_zip,
            commands::plugin_explorer::export_plugin_as_zip,
            commands::plugin_explorer::export_plugin_to_folder,
            // Hooks
            commands::hooks::read_hooks,
            // Claude.md
            commands::claude_md::read_claude_md,
            commands::claude_md::write_config_file,
            // Harness File
            commands::harness_file::read_harness_file,
            commands::harness_file::write_harness_file,
            // Custom Profiles
            commands::profiles::list_custom_profiles,
            commands::profiles::get_custom_profile,
            commands::profiles::save_custom_profile,
            commands::profiles::delete_custom_profile,
            // Settings
            commands::settings::list_claude_dir,
            commands::settings::detect_claude_account,
            // Observatory
            commands::observatory::read_stats_cache,
            commands::observatory::list_sessions_summary,
            commands::observatory::read_session_facet,
            commands::observatory::list_active_sessions,
            commands::observatory::read_live_activity,
            commands::observatory::compute_live_stats,
            commands::observatory::read_session_transcript,
            // Git
            commands::git::check_git_repo,
            commands::git::check_for_updates,
            commands::git::trigger_rebuild,
            // Evaluation
            commands::evaluation::save_evaluation,
            commands::evaluation::get_evaluations,
            commands::evaluation::update_evaluation_score,
            // Pairwise voting
            commands::pairwise::create_evaluation_session,
            commands::pairwise::get_evaluation_session,
            commands::pairwise::reveal_evaluation_session,
            commands::pairwise::save_pairwise_vote,
            commands::pairwise::get_pairwise_votes,
            commands::pairwise::get_pairwise_analytics,
            commands::pairwise::delete_pairwise_vote,
            // Export + Analytics
            commands::export::export_comparison_json,
            commands::export::get_comparator_analytics,
            // Comparator sessions
            commands::comparator::save_comparison,
            commands::comparator::update_comparison_title,
            commands::comparator::update_comparison_status,
            commands::comparator::list_comparisons,
            commands::comparator::get_comparison,
            commands::comparator::delete_comparison,
            commands::comparator::tag_comparison_task_type,
            commands::comparator::get_harness_recommendations,
            // Comparator panels
            commands::comparator_panels::save_panel,
            commands::comparator_panels::update_panel_result,
            commands::comparator_panels::save_file_diffs,
            commands::comparator_panels::get_comparison_diffs,
            commands::comparator_panels::get_panel_diffs,
            // Security
            commands::security::read_permissions,
            commands::security::update_permissions,
            commands::security::list_security_presets,
            commands::security::apply_security_preset,
            commands::security::list_required_env,
            commands::security::set_keychain_secret,
            commands::security::delete_keychain_secret,
            commands::security::read_env_config,
            commands::security::write_env_config,
            // Security — audit log
            commands::security_db::list_audit_entries,
            commands::security_db::clear_audit_entries,
            // File history
            commands::history::read_file_history,
            commands::history::push_file_history,
            commands::history::get_history_size,
            // Sync
            commands::sync::sync_read_file,
            commands::sync::sync_file_exists,
            commands::sync::sync_read_dir,
            commands::sync::sync_write_files,
            commands::surface_write::apply_surface_transaction,
            // Definitions feed: Ed25519 verification the webview cannot do
            // itself (node:crypto is exactly what it cannot load).
            commands::definitions::verify_definitions_signature,
            commands::harness_state::get_cached_definitions,
            commands::harness_state::put_cached_definitions,
            commands::harness_state::get_highest_bundle_number,
            commands::harness_state::record_bundle_number,
            commands::harness_state::record_transaction,
            commands::changes::list_changes,
            commands::changes::undo_change,
            commands::harness_state::migrate_drift_acknowledgements,
            commands::harness_state::acknowledge_drift,
            commands::harness_state::unacknowledge_drift,
            commands::harness_state::list_drift_acknowledgements,
            commands::sync::sync_create_backup,
            commands::sync::sync_list_backups,
            commands::sync::sync_restore_backup,
            // Harness detection (used by Comparator's setup)
            commands::harnesses::detect_harnesses,
            commands::read_scope::detect_installed_tools,
            // Runtime FS scope grants (used by the project scope of Machine, Drift and Compile)
            commands::fs_scope::grant_project_scope,
            commands::fs_scope::choose_project_dir,
            // Quit handshake: the webview answers a held close request
            commands::app_lifecycle::confirm_quit,
            commands::app_lifecycle::set_unsaved_drafts,
            commands::app_lifecycle::quit_request_seen,
            commands::share::save_share_file,
            // Guarded write/rename/remove for the webview's TauriFsProvider
            commands::fs_guarded::guarded_write_file,
            commands::fs_guarded::guarded_rename_file,
            commands::fs_guarded::guarded_remove_file,
            // Allowlisted plugin installer bridge (claude / copilot / codex)
            commands::plugin_installer::run_plugin_installer,
            commands::plugin_installer::which_plugin_installer,
            // Drift (acknowledgement persistence; drift computation itself
            // lives in packages/core, run from the Drift page — see
            // commands/parity.rs module docs)
            commands::parity::acknowledge_drift_item,
            commands::parity::unacknowledge_drift_item,
            commands::parity::get_acknowledged_drift_items,
            // Feedback
            commands::feedback::get_system_info,
            commands::feedback::submit_feedback,
        ])
        // The OS reports a drop to the native layer; remember the paths here
        // so plugin import can accept only paths the user actually dropped.
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                    commands::plugin_explorer::record_dropped_paths(paths);
                }
                // Closing the main window quits the app. Hold it and let the
                // webview decide: it saves, discards, cancels, or answers
                // `confirm_quit` at once when nothing is unsaved.
                // With nothing unsaved the close goes through untouched, so a dead
                // or still-loading webview cannot trap the app. A webview that
                // does not acknowledge in time is overruled by a watchdog.
                tauri::WindowEvent::CloseRequested { api, .. }
                    if window.label() == "main"
                        && commands::app_lifecycle::current_quit_action()
                            == commands::app_lifecycle::QuitAction::AskWebview =>
                {
                    api.prevent_close();
                    commands::app_lifecycle::ask_webview(window.app_handle());
                }
                _ => {}
            }
        })
        // The Quit item is created by the webview (src/lib/app-menu.ts); its
        // click also reaches Rust, which can act when the webview cannot.
        .on_menu_event(|app, event| {
            if event.id().as_ref() == commands::app_lifecycle::QUIT_MENU_ID {
                commands::app_lifecycle::request_quit(app);
            }
        })
        .setup(|app| {
            // The webview's home read scope, generated from the surface
            // registry (commands/read_scope.rs). Granted here, once; no
            // command can add to it.
            commands::read_scope::grant_read_scope(app.handle());

            // Size the main window to 75% of the primary monitor on launch.
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let scale = monitor.scale_factor();
                    let phys = monitor.size();
                    let w = phys.width as f64 / scale * 0.75;
                    let h = phys.height as f64 / scale * 0.75;
                    let _ = window.set_size(LogicalSize::new(w, h));
                    let _ = window.center();
                }
                // When running from a worktree, show the branch in the title bar
                // so multiple app instances are easy to tell apart.
                if let Some(branch) = detect_git_branch() {
                    let _ = window.set_title(&format!("Harness Kit \u{2014} {}", branch));
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_handle, _event| {});
}
