//! The files of one installed skill or plugin, for the Machine scan.
//!
//! The scanner itself is TypeScript and runs in the webview. It cannot read
//! these folders through the fs plugin: on Unix a `dir/**` scope never matches
//! a name starting with a dot, so `.claude-plugin/plugin.json`, `.mcp.json`
//! and hidden scripts would be refused and the scan would miss them.
//!
//! Only folders strictly inside a declared root are read: the skills and
//! plugin folders in `generated/scan-roots.json` (from the surface registry)
//! or a project the user granted. Symlinks are listed and never followed.
//! Limits bound what one folder can return; what they leave out is reported.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use walkdir::WalkDir;

const SCAN_ROOTS_JSON: &str = include_str!("../../generated/scan-roots.json");

/// Bytes returned to recognise a program or an archive (tar's marker ends at 262).
const HEAD_BYTES: usize = 512;

#[derive(Clone, Copy)]
struct Limits {
    /// Files listed; the rest are only counted.
    files: usize,
    /// Largest file returned with its text. The webview passes the same limit
    /// to the scanner (MAX_TEXT_BYTES in installed-scan.ts).
    file_bytes: u64,
    /// Text returned for the whole folder.
    total_bytes: u64,
}

const LIMITS: Limits = Limits { files: 5_000, file_bytes: 1024 * 1024, total_bytes: 24 * 1024 * 1024 };

#[derive(Debug, Serialize)]
pub struct InstalledFile {
    /// Relative to the folder, `/`-separated.
    pub(crate) path: String,
    pub(crate) size: u64,
    pub(crate) head: Vec<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) symlink: bool,
}

#[derive(Debug, Serialize)]
pub struct InstalledFolder {
    files: Vec<InstalledFile>,
    unlisted: usize,
}

fn scan_roots() -> &'static [String] {
    static ROOTS: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    ROOTS
        .get_or_init(|| serde_json::from_str(SCAN_ROOTS_JSON).expect("generated scan-roots.json must parse"))
        .get(super::surface_write::current_platform())
        .map_or(&[], Vec::as_slice)
}

/// The canonical folder, when it lies strictly inside one of `roots` under `home`
/// or inside a project for which `granted` holds.
fn resolve(path: &Path, home: &Path, roots: &[String], granted: impl Fn(&Path) -> bool) -> Result<PathBuf, String> {
    let dir = path.canonicalize().map_err(|e| format!("Folder not found: {e}"))?;
    if !dir.is_dir() {
        return Err("Not a folder".to_string());
    }
    // Roots are resolved too, so a linked ~/.claude (a dotfiles repo) still works.
    let declared = roots
        .iter()
        .filter_map(|root| home.join(root).canonicalize().ok())
        .any(|root| dir != root && dir.starts_with(&root));
    if declared || granted(&dir) {
        Ok(dir)
    } else {
        Err("This folder is outside the skill and plugin folders Harness Kit reads".to_string())
    }
}

/// `text` is left out when the file is over its limit or the folder's.
fn read_file(path: &Path, size: u64, limits: Limits, budget: &mut u64) -> std::io::Result<(Vec<u8>, Option<String>)> {
    let file = std::fs::File::open(path)?;
    if size > limits.file_bytes || size > *budget {
        let mut head = Vec::new();
        file.take(HEAD_BYTES as u64).read_to_end(&mut head)?;
        return Ok((head, None));
    }
    let mut bytes = Vec::new();
    // The file can grow between the two calls; never read past the limit.
    file.take(limits.file_bytes).read_to_end(&mut bytes)?;
    *budget = budget.saturating_sub(bytes.len() as u64);
    let head = bytes[..bytes.len().min(HEAD_BYTES)].to_vec();
    Ok((head, Some(String::from_utf8_lossy(&bytes).into_owned())))
}

fn read_folder(dir: &Path, limits: Limits) -> InstalledFolder {
    let mut files = Vec::new();
    let mut unlisted = 0;
    let mut budget = limits.total_bytes;
    let walk = WalkDir::new(dir)
        .min_depth(1)
        .follow_links(false)
        // Files before folders, so a big dependency folder cannot use up the
        // limits before the item's own top-level files are read.
        .sort_by(|a, b| {
            (a.file_type().is_dir(), a.file_name() == "node_modules", a.file_name())
                .cmp(&(b.file_type().is_dir(), b.file_name() == "node_modules", b.file_name()))
        })
        .into_iter()
        .filter_entry(|e| !(e.depth() == 1 && e.file_name() == ".git"));
    for entry in walk {
        let Ok(entry) = entry else {
            unlisted += 1;
            continue;
        };
        let kind = entry.file_type();
        if kind.is_dir() {
            continue;
        }
        if files.len() >= limits.files {
            unlisted += 1;
            continue;
        }
        let relative = entry.path().strip_prefix(dir).unwrap_or(entry.path());
        let path = relative.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        let size = entry.metadata().map_or(0, |m| m.len());
        // A pipe or socket would block the read; it is listed without text.
        let (head, text) = if kind.is_file() {
            read_file(entry.path(), size, limits, &mut budget).unwrap_or_default()
        } else {
            Default::default()
        };
        files.push(InstalledFile { path, size, head, text, symlink: kind.is_symlink() });
    }
    InstalledFolder { files, unlisted }
}

#[tauri::command]
pub async fn read_installed_item(path: String) -> Result<InstalledFolder, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs::home_dir().ok_or("Could not resolve home directory")?;
        let dir = resolve(Path::new(&path), &home, scan_roots(), super::fs_scope::is_granted_root)?;
        Ok(read_folder(&dir, LIMITS))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn roots() -> Vec<String> {
        vec![".claude/skills".into()]
    }

    fn find<'a>(folder: &'a InstalledFolder, path: &str) -> &'a InstalledFile {
        folder.files.iter().find(|f| f.path == path).unwrap_or_else(|| panic!("{path} not listed"))
    }

    #[test]
    fn generated_roots_cover_skills_and_plugins() {
        for root in [".claude/skills", ".claude/plugins/cache", ".codex/plugins/cache", ".copilot/installed-plugins"] {
            assert!(scan_roots().iter().any(|r| r == root), "{root}");
        }
    }

    #[test]
    fn reads_only_folders_strictly_inside_a_root() {
        let home = tempfile::tempdir().unwrap();
        let skill = home.path().join(".claude/skills/demo");
        fs::create_dir_all(&skill).unwrap();
        fs::create_dir_all(home.path().join(".ssh")).unwrap();
        let check = |p: PathBuf| resolve(&p, home.path(), &roots(), |_| false);
        assert!(check(skill.clone()).is_ok());
        assert!(check(home.path().join(".claude/skills")).is_err());
        assert!(check(home.path().join(".ssh")).is_err());
        assert!(check(skill.join("../../../.ssh")).is_err());
        assert!(check(skill.join("missing")).is_err());
        assert!(resolve(&home.path().join(".ssh"), home.path(), &roots(), |_| true).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_root_is_refused_and_links_inside_are_not_followed() {
        use std::os::unix::fs::symlink;
        let home = tempfile::tempdir().unwrap();
        let skills = home.path().join(".claude/skills");
        fs::create_dir_all(skills.join("demo")).unwrap();
        fs::create_dir(home.path().join("private")).unwrap();
        fs::write(home.path().join("private/key"), "k").unwrap();
        symlink(home.path().join("private"), skills.join("out")).unwrap();
        assert!(resolve(&skills.join("out"), home.path(), &roots(), |_| false).is_err());

        symlink(home.path().join("private/key"), skills.join("demo/file")).unwrap();
        symlink(home.path().join("private"), skills.join("demo/dir")).unwrap();
        let folder = read_folder(&skills.join("demo"), LIMITS);
        assert_eq!(folder.files.len(), 2);
        assert!(folder.files.iter().all(|f| f.symlink && f.text.is_none() && f.head.is_empty()));
    }

    #[test]
    fn returns_dot_folders_and_skips_git() {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [(".claude-plugin/plugin.json", "{}"), (".mcp.json", "{}"), (".git/config", "x")] {
            let file = dir.path().join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let folder = read_folder(dir.path(), LIMITS);
        assert_eq!(find(&folder, ".claude-plugin/plugin.json").text.as_deref(), Some("{}"));
        assert_eq!(folder.files.len(), 2);
    }

    #[test]
    fn limits_leave_text_out_and_say_so() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "12345").unwrap();
        fs::write(dir.path().join("big.bin"), vec![0x7f; 2000]).unwrap();
        fs::create_dir(dir.path().join("lib")).unwrap();
        fs::write(dir.path().join("lib/b.js"), "12345").unwrap();
        fs::write(dir.path().join("lib/c.js"), "1").unwrap();
        let folder = read_folder(dir.path(), Limits { files: 3, file_bytes: 1000, total_bytes: 8 });
        assert_eq!(find(&folder, "a.md").text.as_deref(), Some("12345"));
        let big = find(&folder, "big.bin");
        assert_eq!((big.size, big.head.len(), big.text.is_none()), (2000, HEAD_BYTES, true));
        // Past the folder's total: listed, without text.
        assert!(find(&folder, "lib/b.js").text.is_none());
        assert_eq!(folder.unlisted, 1);
    }
}
