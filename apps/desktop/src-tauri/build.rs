fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                // Plugins
                "list_installed_plugins",
                "list_marketplaces",
                "check_plugin_updates",
                "uninstall_plugin",
                // Plugin Explorer
                "read_plugin_tree",
                "read_plugin_file",
                "write_plugin_file",
                "import_plugin_from_path",
                "import_plugin_from_zip",
                "export_plugin_as_zip",
                "export_plugin_to_folder",
                // Hooks
                "read_hooks",
                // Claude.md
                "read_claude_md",
                "write_config_file",
                // Custom Profiles
                "list_custom_profiles",
                "get_custom_profile",
                "save_custom_profile",
                "delete_custom_profile",
                // Settings
                "list_claude_dir",
                "detect_claude_account",
                // Observatory
                "read_stats_cache",
                "list_sessions_summary",
                "read_session_facet",
                "list_active_sessions",
                "read_live_activity",
                "compute_live_stats",
                "read_session_transcript",
                // Git
                "check_git_repo",
                "check_for_updates",
                "trigger_rebuild",
                // Evaluation
                "save_evaluation",
                "get_evaluations",
                "update_evaluation_score",
                // Pairwise voting
                "create_evaluation_session",
                "get_evaluation_session",
                "reveal_evaluation_session",
                "save_pairwise_vote",
                "get_pairwise_votes",
                "get_pairwise_analytics",
                "delete_pairwise_vote",
                // Export + Analytics
                "export_comparison_json",
                "get_comparator_analytics",
                // Comparator — sessions
                "save_comparison",
                "update_comparison_title",
                "update_comparison_status",
                "list_comparisons",
                "get_comparison",
                "delete_comparison",
                "tag_comparison_task_type",
                "get_harness_recommendations",
                // Comparator — panels
                "save_panel",
                "update_panel_result",
                "save_file_diffs",
                "get_comparison_diffs",
                "get_panel_diffs",
                // Security
                "read_permissions",
                "update_permissions",
                "list_security_presets",
                "apply_security_preset",
                "list_required_env",
                "set_keychain_secret",
                "delete_keychain_secret",
                "read_env_config",
                "write_env_config",
                // Security — audit log
                "list_audit_entries",
                "clear_audit_entries",
                // File history
                "read_file_history",
                "push_file_history",
                "get_history_size",
                // Sync
                "sync_read_file",
                "sync_file_exists",
                "sync_read_dir",
                "sync_write_files",
                "apply_surface_transaction",
                "record_transaction",
                "list_changes",
                "undo_change",
                "migrate_drift_acknowledgements",
                "acknowledge_drift",
                "unacknowledge_drift",
                "list_drift_acknowledgements",
                "sync_create_backup",
                "sync_list_backups",
                "sync_restore_backup",
                // Harness file
                "read_harness_file",
                "write_harness_file",
                // Harness detection (used by Fleet)
                "detect_harnesses",
                "detect_installed_tools",
                // Files of one installed skill or plugin, for the Machine scan
                "read_installed_item",
                // Runtime FS scope grants (used by Fleet/Drift's project scope)
                "grant_project_scope",
                "choose_project_dir",
                "confirm_quit",
                "set_unsaved_drafts",
                "quit_request_seen",
                // Share: Rust opens the Save dialog; the path never comes from the page
                "save_share_file",
                // Guarded write/rename/remove for the webview's TauriFsProvider
                "guarded_write_file",
                "guarded_rename_file",
                "guarded_remove_file",
                // Allowlisted plugin installer bridge
                "run_plugin_installer",
                "which_plugin_installer",
                // Drift (acknowledgement persistence)
                "acknowledge_drift_item",
                "unacknowledge_drift_item",
                "get_acknowledged_drift_items",
                // Definitions feed: Ed25519 verification (the webview cannot
                // use node:crypto, which is what this replaces).
                "verify_definitions_signature",
                "get_cached_definitions",
                "put_cached_definitions",
                "get_highest_bundle_number",
                "record_bundle_number",
                // Feedback
                "get_system_info",
                "submit_feedback",
            ]),
        ),
    )
    .expect("error while running tauri-build");
}
