//! The webview's home read scope, generated from the surface registry.
//!
//! `generated/read-scope.json` lists every home-relative path Machine
//! observation reads (config stores, read-only ones included, detection
//! probes, marketplace, enablement and `writeWhen` files), per platform, split
//! into exact paths and recursive directories. It is written by
//! apps/desktop/scripts/generate-write-scope.mjs and checked by a vitest drift
//! test, so a new surface in the registry reaches the desktop without a
//! hand-edited capability.
//!
//! The scope is granted once, at app setup, through tauri-plugin-fs's runtime
//! scope. No command lets the webview add read paths. A definitions bundle
//! fetched at runtime cannot widen this list either: it is embedded at build
//! time on purpose, so a bundle that moves a store to a new path can only be
//! read there after a release regenerates this file.
//!
//! The same file carries the app bundle and binary names detection looks up.
//! `detect_installed_tools` checks them in Rust and takes no paths from the
//! webview, so the capability needs no /Applications scope.

use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

const READ_SCOPE_JSON: &str = include_str!("../../generated/read-scope.json");

#[derive(Debug, Deserialize)]
struct PlatformScope {
    files: Vec<String>,
    directories: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Detection {
    app_bundles: Vec<String>,
    binaries: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ReadScopeFile {
    darwin: PlatformScope,
    linux: PlatformScope,
    win32: PlatformScope,
    detection: Detection,
}

fn read_scope() -> &'static ReadScopeFile {
    static SCOPE: OnceLock<ReadScopeFile> = OnceLock::new();
    SCOPE.get_or_init(|| {
        serde_json::from_str(READ_SCOPE_JSON).expect("generated read-scope.json must parse")
    })
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn platform_scope(platform: &str) -> Option<&'static PlatformScope> {
    let scope = read_scope();
    match platform {
        "darwin" => Some(&scope.darwin),
        "linux" => Some(&scope.linux),
        "win32" => Some(&scope.win32),
        _ => None,
    }
}

/// `relative` joined onto `home`, or None when it is empty, absolute or
/// climbs out with `..`. The generated file never holds such a path; this
/// keeps a bad regeneration from granting anything outside home.
fn under_home(home: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    if relative.is_empty() || path.is_absolute() || relative.starts_with('~') {
        return None;
    }
    if path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    Some(home.join(path))
}

/// What setup grants: exact paths, and directories granted recursively.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ReadGrants {
    pub files: Vec<PathBuf>,
    pub directories: Vec<PathBuf>,
}

/// The read grants for `platform`, expanded against `home`.
pub(crate) fn grant_list(home: &Path, platform: &str) -> ReadGrants {
    let Some(scope) = platform_scope(platform) else {
        return ReadGrants { files: vec![], directories: vec![] };
    };
    ReadGrants {
        files: scope.files.iter().filter_map(|p| under_home(home, p)).collect(),
        directories: scope.directories.iter().filter_map(|p| under_home(home, p)).collect(),
    }
}

/// Grant the generated read scope to the webview's fs plugin. Called once
/// from app setup; a path that fails to register is skipped, not fatal.
pub fn grant_read_scope(app: &tauri::AppHandle) {
    use tauri_plugin_fs::FsExt;
    let Some(home) = dirs::home_dir() else { return };
    let grants = grant_list(&home, current_platform());
    let scope = app.fs_scope();
    for file in &grants.files {
        let _ = scope.allow_file(file);
    }
    for directory in &grants.directories {
        let _ = scope.allow_directory(directory, true);
    }
}

/// App bundles and binaries from the registry that this machine has.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTools {
    pub app_bundles: Vec<String>,
    pub binaries: Vec<String>,
}

/// Folders a macOS `.app` bundle is looked up in. Other platforms have no
/// `.app` bundles, so the registry's names are only checked on macOS.
fn app_roots(home: &Path) -> Vec<PathBuf> {
    if cfg!(target_os = "macos") {
        vec![PathBuf::from("/Applications"), home.join("Applications")]
    } else {
        vec![]
    }
}

/// Names a binary can have on disk: Windows adds the PATHEXT extensions.
fn binary_candidates(binary: &str) -> Vec<String> {
    if cfg!(target_os = "windows") {
        let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".into());
        let mut names = vec![binary.to_string()];
        names.extend(exts.split(';').filter(|e| !e.is_empty()).map(|e| format!("{binary}{}", e.to_lowercase())));
        names
    } else {
        vec![binary.to_string()]
    }
}

fn on_path(binary: &str, path_env: &OsStr) -> bool {
    binary_candidates(binary)
        .iter()
        .any(|name| super::plugin_installer::find_in_path(name, path_env).is_some())
}

/// Which of `bundles` exist under `roots` and which of `binaries` are on
/// `path_env`. Names with a path separator are ignored.
pub(crate) fn find_installed(
    bundles: &[String],
    binaries: &[String],
    roots: &[PathBuf],
    path_env: Option<&OsStr>,
) -> InstalledTools {
    let plain = |name: &String| !name.is_empty() && !name.contains(['/', '\\']) && name != "..";
    InstalledTools {
        app_bundles: bundles
            .iter()
            .filter(|b| plain(b) && roots.iter().any(|root| root.join(b.as_str()).is_dir()))
            .cloned()
            .collect(),
        binaries: binaries
            .iter()
            .filter(|b| plain(b) && path_env.is_some_and(|env| on_path(b, env)))
            .cloned()
            .collect(),
    }
}

/// Detection beyond the fs scope (AC-5, AC-6, AC-15): which of the registry's
/// app bundles and required binaries this machine has. Takes no arguments, so
/// the webview cannot use it to probe arbitrary paths.
#[tauri::command]
pub async fn detect_installed_tools() -> InstalledTools {
    let detection = &read_scope().detection;
    let home = dirs::home_dir().unwrap_or_default();
    let path_env = std::env::var_os("PATH");
    find_installed(&detection.app_bundles, &detection.binaries, &app_roots(&home), path_env.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_file_parses_for_every_platform() {
        for platform in ["darwin", "linux", "win32"] {
            let scope = platform_scope(platform).unwrap();
            assert!(!scope.files.is_empty(), "{platform} has files");
            assert!(!scope.directories.is_empty(), "{platform} has directories");
        }
        assert!(!read_scope().detection.binaries.is_empty());
    }

    #[test]
    fn grants_expand_against_home() {
        let home = Path::new("/Users/example");
        let grants = grant_list(home, "darwin");
        assert!(grants.files.contains(&home.join(".claude.json")));
        assert!(grants.files.contains(&home.join(".codeium/windsurf/mcp_config.json")));
        assert!(grants.directories.contains(&home.join(".claude/skills")));
        assert!(grants.files.iter().chain(&grants.directories).all(|p| p.starts_with(home)));
        assert!(!grants.files.contains(&home.to_path_buf()));
    }

    #[test]
    fn grants_follow_the_platform() {
        let home = Path::new("/home/example");
        let linux = grant_list(home, "linux");
        assert!(linux.files.contains(&home.join(".config/Claude/claude_desktop_config.json")));
        let darwin = grant_list(home, "darwin");
        assert!(!darwin.files.contains(&home.join(".config/Claude/claude_desktop_config.json")));
        assert_eq!(grant_list(home, "plan9"), ReadGrants { files: vec![], directories: vec![] });
    }

    #[test]
    fn under_home_refuses_escapes() {
        let home = Path::new("/home/example");
        assert_eq!(under_home(home, ""), None);
        assert_eq!(under_home(home, "/etc/passwd"), None);
        assert_eq!(under_home(home, "~/.ssh"), None);
        assert_eq!(under_home(home, "../other/.ssh"), None);
        assert_eq!(under_home(home, ".claude/../.ssh"), None);
        assert_eq!(under_home(home, "./.claude.json"), None);
        assert_eq!(under_home(home, ".claude.json"), Some(home.join(".claude.json")));
    }

    #[cfg(unix)]
    #[test]
    fn finds_bundles_and_binaries_by_name_only() {
        use std::os::unix::fs::PermissionsExt;
        let apps = tempfile::tempdir().unwrap();
        std::fs::create_dir(apps.path().join("Grok Build.app")).unwrap();
        let bin = tempfile::tempdir().unwrap();
        let grok = bin.path().join("grok");
        std::fs::write(&grok, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&grok, std::fs::Permissions::from_mode(0o755)).unwrap();

        let found = find_installed(
            &["Grok Build.app".into(), "Devin.app".into(), "../Grok Build.app".into()],
            &["grok".into(), "agy".into(), "../grok".into()],
            &[apps.path().to_path_buf()],
            Some(bin.path().as_os_str()),
        );
        assert_eq!(
            found,
            InstalledTools { app_bundles: vec!["Grok Build.app".into()], binaries: vec!["grok".into()] }
        );
        assert_eq!(find_installed(&[], &["grok".into()], &[], None), InstalledTools::default());
    }
}
