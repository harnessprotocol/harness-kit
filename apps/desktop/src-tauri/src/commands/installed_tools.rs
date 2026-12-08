//! Detection beyond the webview's fs scope: the registry's macOS app bundles
//! and required binaries.
//!
//! The webview's home READ scope is not granted here. It is a generated,
//! per-platform capability (`capabilities/read-scope.json`, written by
//! apps/desktop/scripts/generate-write-scope.mjs) whose allow lists sit on the
//! read commands only, so a read-only store never becomes mkdir-reachable. A
//! definitions bundle fetched at runtime cannot widen it: it is fixed at build
//! time on purpose.
//!
//! `generated/detection.json`, from the same generator, lists the app bundle
//! and binary names. `detect_installed_tools` checks them in Rust and takes no
//! paths from the webview, so the capability needs no /Applications scope.

use serde::{Deserialize, Serialize};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const DETECTION_JSON: &str = include_str!("../../generated/detection.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Detection {
    app_bundles: Vec<String>,
    binaries: Vec<String>,
}

fn detection() -> &'static Detection {
    static DETECTION: OnceLock<Detection> = OnceLock::new();
    DETECTION.get_or_init(|| {
        serde_json::from_str(DETECTION_JSON).expect("generated detection.json must parse")
    })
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
    let detection = detection();
    let home = dirs::home_dir().unwrap_or_default();
    let path_env = std::env::var_os("PATH");
    find_installed(&detection.app_bundles, &detection.binaries, &app_roots(&home), path_env.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_detection_parses() {
        assert!(detection().binaries.iter().any(|b| b == "grok"));
        assert!(detection().app_bundles.iter().any(|b| b == "Grok Build.app"));
        assert!(!detection().binaries.iter().any(|b| b == "agent"));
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
