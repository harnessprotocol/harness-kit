/**
 * Injected into the browser page before load via page.addInitScript().
 * Provides a mock window.__TAURI_INTERNALS__ so invoke() works in Playwright
 * without needing the actual Tauri runtime.
 *
 * Add to MOCK_RESPONSES for any command the tests need to exercise.
 */

export const MOCK_RESPONSES: Record<string, unknown> = {
  read_harness_file: {
    found: true,
    content: 'version: "1"\nmetadata:\n  name: test-harness\n',
    path: "~/.harness/harness.yaml",
  },
  list_installed_plugins: [],
  confirm_quit: null,
  set_unsaved_drafts: null,
  quit_request_seen: null,
  which_plugin_installer: null,
  run_plugin_installer: { status: "spawn-failed", reason: "mock" },
  check_plugin_updates: [],
  list_marketplaces: [],
  read_plugin_tree: { name: "root", children: [], files: [] },
  list_sessions_summary: [],
  read_stats_cache: null,
  read_live_activity: [],
  list_active_sessions: [],
  // Shape must match InstalledTools (commands/installed_tools.rs).
  detect_installed_tools: { appBundles: [], binaries: [] },
  check_git_repo: { isGitRepo: false, branch: null, currentCommit: null },
  read_permissions: { allow: [], deny: [], ask: [], tools: { allow: [], deny: [], ask: [] }, paths: { writable: [], readonly: [] }, network: { allowedHosts: [] }, sha256: null },
  list_security_presets: [],
  list_required_env: [],
  list_audit_entries: [],
  board_server_check_installed: false,
  read_env_config: { entries: [], sha256: null },
  sync_list_backups: [],
  // Drift (acknowledgement persistence — drift itself is computed by
  // @harness-kit/core against the mocked FsProvider, not IPC)
  // The three below are the RETIRED commands against the desktop's own
  // comparator.db; they are kept only until parity.rs is removed.
  acknowledge_drift_item: null,
  unacknowledge_drift_item: null,
  get_acknowledged_drift_items: [],
  // AC-37: acknowledgements now live in the shared harness.db.
  migrate_drift_acknowledgements: 0,
  acknowledge_drift: null,
  unacknowledge_drift: null,
  list_drift_acknowledgements: [],
  // Chat
  chat_save_room: null,
  chat_leave_room: null,
  chat_list_rooms: [],
  chat_save_messages: null,
  chat_load_messages: [],
  chat_purge_room: null,
};

/**
 * Script string to inject. Call addInitScript with this.
 * Must be self-contained (no imports).
 */
export function buildBridgeScript(responses: Record<string, unknown>): string {
  return `
    (function() {
      const RESPONSES = ${JSON.stringify(responses)};

      window.__TAURI_INTERNALS__ = {
        invoke: function(cmd, args) {
          return new Promise(function(resolve, reject) {
            const response = RESPONSES[cmd];
            if (cmd.indexOf('plugin:event|') === 0) {
              // Event API (quit request listener): listen resolves an event id.
              setTimeout(function() { resolve(0); }, 0);
            } else if (cmd.indexOf('plugin:menu|') === 0) {
              // Native menu API (AC-40): constructors resolve [rid, id]; other calls ignore the value.
              setTimeout(function() { resolve([1, 'mock-menu']); }, 0);
            } else if (response !== undefined) {
              setTimeout(function() { resolve(response); }, 0);
            } else {
              setTimeout(function() {
                reject('Mock: no response registered for command: ' + cmd);
              }, 0);
            }
          });
        },
        listen: function(event, handler) {
          return Promise.resolve(function() {});
        },
        transformCallback: function(handler, once) {
          return 0;
        },
      };

      // listen()'s unlisten calls this when a listener unmounts.
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: function() {} };

      window.__TAURI__ = { invoke: window.__TAURI_INTERNALS__.invoke };
    })();
  `;
}
