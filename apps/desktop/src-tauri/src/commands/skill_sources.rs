//! Git repositories the user added as skill sources.
//!
//! The webview names a repository address and gets back what skills it holds.
//! Everything in the repository is untrusted, and so is the address, since any
//! webview script can call these commands. So:
//!
//! - Only `https://` addresses without a user name, query or fragment are
//!   accepted (`check_url`), and they reach git after `--`.
//! - One fixed `git clone` runs: bare, so nothing is checked out and no link,
//!   hook, filter or submodule in the repository takes effect. Git prompts for
//!   nothing. Time, disk use and output are limited.
//! - The download is kept under `~/.harness/cache/sources/<hash of the address>`.
//!   Reads come from it by object id, with its remote removed, so reading never
//!   uses the network.
//! - Files are returned as text and never written here. Installing a skill goes
//!   through `apply_surface_transaction`, which has its own path rules.

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};

use super::installed_item::InstalledFile;
use super::plugin_installer::find_in_path;

const MAX_URL: usize = 500;
/// Git leaves larger files out of the download where the server allows it.
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const MAX_LIST_BYTES: usize = 64 * 1024 * 1024;
const MAX_SKILLS: usize = 1_000;
/// Enough of SKILL.md to read its name and description.
const MANIFEST_BYTES: usize = 8 * 1024;
const MAX_MANIFEST_TOTAL: u64 = 32 * 1024 * 1024;
/// Files listed for one skill, and the text returned for it.
const MAX_SKILL_FILES: usize = 2_000;
const MAX_SKILL_BYTES: u64 = 24 * 1024 * 1024;
const HEAD_BYTES: usize = 512;
const READ_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
struct CloneLimits {
    time: Duration,
    disk: u64,
}
const CLONE_LIMITS: CloneLimits = CloneLimits { time: Duration::from_secs(180), disk: 500 * 1024 * 1024 };

#[derive(Debug, Serialize, PartialEq)]
pub struct SourceSkill {
    /// The skill's folder in the repository; empty for the repository itself.
    path: String,
    /// The start of its SKILL.md.
    manifest: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct SourceListing {
    commit: String,
    skills: Vec<SourceSkill>,
    /// Skills left out because the repository holds too many.
    unlisted: usize,
}

/// One skill's files, in the form the scanner reads.
#[derive(Debug, Serialize)]
pub struct SourceFolder {
    files: Vec<InstalledFile>,
    unlisted: usize,
}

// ── address ─────────────────────────────────────────────────────

/// Accept `https://host[:port]/path` in plain characters only. Git reads no
/// option, other transport, credential or second address out of such a string.
fn check_url(url: &str) -> Result<(), String> {
    let refuse = |why: &str| Err(format!("This address can't be used: {why}."));
    if url.len() > MAX_URL {
        return refuse("it is too long");
    }
    let Some(rest) = url.strip_prefix("https://") else {
        return refuse("it must start with https://");
    };
    let Some((authority, path)) = rest.split_once('/') else {
        return refuse("it names no repository");
    };
    if authority.contains('@') {
        return refuse("it holds a user name or password");
    }
    let (host, port) = authority.split_once(':').map_or((authority, None), |(h, p)| (h, Some(p)));
    let label = |l: &str| !l.is_empty() && !l.starts_with('-') && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !host.split('.').all(label) || port.is_some_and(|p| p.parse::<u16>().is_err()) {
        return refuse("its host name is not valid");
    }
    let segment = |s: &str| {
        !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '~' | '+'))
    };
    if !path.split('/').all(segment) {
        return refuse("its path is not a plain repository path");
    }
    Ok(())
}

fn sources_root() -> Result<PathBuf, String> {
    Ok(dirs::home_dir().ok_or("Could not resolve home directory")?.join(".harness/cache/sources"))
}

fn cache_name(url: &str) -> String {
    Sha256::digest(url.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

// ── git ─────────────────────────────────────────────────────────

/// Git with none of the caller's repository settings, and no way to ask for input.
fn git(path_env: &OsStr) -> Result<Command, String> {
    let binary = find_in_path(if cfg!(windows) { "git.exe" } else { "git" }, path_env)
        .ok_or("Git was not found. Install it, then try again.")?;
    let mut cmd = Command::new(binary);
    for (name, _) in std::env::vars_os() {
        let text = name.to_string_lossy();
        // GIT_DIR and the like would point git elsewhere; certificates and config files are the user's setup.
        if text.starts_with("GIT_") && !text.starts_with("GIT_SSL_") && !text.starts_with("GIT_CONFIG_") {
            cmd.env_remove(&name);
        }
    }
    cmd.env("PATH", path_env)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS", "")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .kill_on_drop(true);
    // Its own group, so stopping git also stops the helper that downloads.
    #[cfg(unix)]
    cmd.process_group(0);
    Ok(cmd)
}

async fn stop(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // SAFETY: signals the process group this child leads; no memory is shared.
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
    }
    let _ = child.kill().await;
}

/// Run git over a downloaded repository and return its output, at most `cap` bytes.
async fn read_git(path_env: &OsStr, repo: &Path, args: &[&str], stdin: Vec<u8>, cap: usize) -> Result<Vec<u8>, String> {
    let mut cmd = git(path_env)?;
    cmd.arg("--git-dir").arg(repo).args(args);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start git: {e}"))?;
    let mut input = child.stdin.take().expect("stdin is piped");
    let output = child.stdout.take().expect("stdout is piped");
    // Written beside the read: git answers while it is still being asked.
    let writer = tokio::spawn(async move {
        let _ = input.write_all(&stdin).await;
    });
    let mut bytes = Vec::new();
    let read = tokio::time::timeout(READ_TIMEOUT, async {
        output.take(cap as u64 + 1).read_to_end(&mut bytes).await?;
        if bytes.len() > cap {
            return Ok(None);
        }
        child.wait().await.map(Some)
    })
    .await;
    writer.abort();
    match read {
        Ok(Ok(Some(status))) if status.success() => Ok(bytes),
        Ok(Ok(Some(_))) => Err("Git could not read the downloaded repository. Check it again.".into()),
        Ok(Err(e)) => Err(format!("Could not read from git: {e}")),
        Ok(Ok(None)) => {
            stop(&mut child).await;
            Err("This repository is too large to list.".into())
        }
        Err(_) => {
            stop(&mut child).await;
            Err("Reading this repository took too long.".into())
        }
    }
}

fn disk_use(dir: &Path) -> u64 {
    walkdir::WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

/// The last line git printed, without control characters, for an error message.
fn last_line(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let line = text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no reason given");
    line.chars().filter(|c| !c.is_control()).take(300).collect()
}

/// Download the newest commit of `url` into `dest`. `transports` are the only ones git may use.
async fn clone(path_env: &OsStr, url: &str, dest: &Path, transports: &[&str], limits: CloneLimits) -> Result<(), String> {
    let mut cmd = git(path_env)?;
    cmd.args(["-c", "protocol.allow=never"]);
    for transport in transports {
        cmd.arg("-c").arg(format!("protocol.{transport}.allow=always"));
    }
    cmd.args([
        "-c", "core.hooksPath=/dev/null",
        // Large objects are streamed, so a packed one cannot fill memory.
        "-c", "core.bigFileThreshold=16m",
        "-c", "fetch.recurseSubmodules=false",
        // The user's own setting would leave a remote of another name behind.
        "-c", "clone.defaultRemoteName=origin",
        "clone", "--quiet", "--bare", "--depth=1", "--single-branch", "--no-tags", "--template=",
    ]);
    cmd.arg(format!("--filter=blob:limit={MAX_FILE_BYTES}"));
    cmd.arg("--").arg(url).arg(dest);
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start git: {e}"))?;
    let mut pipe = child.stderr.take().expect("stderr is piped");
    let errors = tokio::spawn(async move {
        // Keeps the end only: a server can send any number of messages.
        let (mut tail, mut chunk) = (Vec::new(), [0u8; 4096]);
        while let Ok(n) = pipe.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&chunk[..n]);
            let excess = tail.len().saturating_sub(16 * 1024);
            tail.drain(..excess);
        }
        tail
    });
    let started = std::time::Instant::now();
    let status = loop {
        if let Ok(status) = tokio::time::timeout(Duration::from_millis(250), child.wait()).await {
            break status.map_err(|e| format!("Could not wait for git: {e}"))?;
        }
        let too_slow = started.elapsed() > limits.time;
        if too_slow || disk_use(dest) > limits.disk {
            stop(&mut child).await;
            return Err(if too_slow {
                "Downloading this repository took too long.".into()
            } else {
                format!("This repository is over {} MB.", limits.disk / 1024 / 1024)
            });
        }
    };
    if !status.success() {
        let tail = tokio::time::timeout(Duration::from_secs(2), errors).await.ok().and_then(Result::ok).unwrap_or_default();
        let said = last_line(&tail);
        // Git asks for a sign-in both for a private repository and for one that does not exist.
        if ["could not read Username", "Authentication failed", "' not found"].iter().any(|s| said.contains(s)) {
            return Err("There is no repository at this address, or it is private and Git has no sign-in for it.".into());
        }
        return Err(format!("Git could not download this repository: {said}"));
    }
    if disk_use(dest) > limits.disk {
        return Err(format!("This repository is over {} MB.", limits.disk / 1024 / 1024));
    }
    // Without a remote, reading a file that was left out says "missing" instead of downloading it.
    for args in [["config", "--remove-section", "remote.origin"], ["config", "--unset-all", "extensions.partialClone"]] {
        let mut cmd = git(path_env)?;
        cmd.arg("--git-dir").arg(dest).args(args);
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        // The second fails when the server sent every file; nothing is left to unset then.
        let _ = cmd.status().await;
    }
    let config = std::fs::read_to_string(dest.join("config")).map_err(|e| e.to_string())?;
    if config.contains("[remote") || config.to_lowercase().contains("partialclone") {
        return Err("Could not detach the download from its server.".into());
    }
    Ok(())
}

// ── reading ─────────────────────────────────────────────────────

struct TreeEntry {
    mode: String,
    oid: String,
    path: String,
}

/// `git ls-tree -z` output. Entries whose path is not UTF-8 are dropped: no skill can be installed from one.
fn parse_tree(bytes: &[u8]) -> Vec<TreeEntry> {
    bytes
        .split(|b| *b == 0)
        .filter_map(|record| {
            let (meta, path) = std::str::from_utf8(record).ok()?.split_once('\t')?;
            let mut parts = meta.split(' ');
            let (mode, _kind, oid) = (parts.next()?, parts.next()?, parts.next()?);
            Some(TreeEntry { mode: mode.into(), oid: oid.into(), path: path.into() })
        })
        .collect()
}

fn is_oid(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

const REGULAR: [&str; 2] = ["100644", "100755"];

/// Sizes by object id. A file that was left out of the download is absent.
async fn sizes(path_env: &OsStr, repo: &Path, oids: &[&str]) -> Result<HashMap<String, u64>, String> {
    let input = oids.iter().flat_map(|oid| [oid.as_bytes(), b"\n"].concat()).collect();
    let out = read_git(path_env, repo, &["cat-file", "--batch-check"], input, MAX_LIST_BYTES).await?;
    Ok(String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|line| {
            let mut parts = line.split(' ');
            let (oid, kind, size) = (parts.next()?, parts.next()?, parts.next()?);
            (kind == "blob").then_some(())?;
            Some((oid.to_string(), size.parse().ok()?))
        })
        .collect())
}

/// Contents by object id. Ask only for objects whose size was checked.
async fn contents(path_env: &OsStr, repo: &Path, oids: &[&str], cap: usize) -> Result<HashMap<String, Vec<u8>>, String> {
    let input = oids.iter().flat_map(|oid| [oid.as_bytes(), b"\n"].concat()).collect();
    let out = read_git(path_env, repo, &["cat-file", "--batch"], input, cap + oids.len() * 128).await?;
    let mut found = HashMap::new();
    let mut rest = out.as_slice();
    while let Some(end) = rest.iter().position(|b| *b == b'\n') {
        let header = String::from_utf8_lossy(&rest[..end]).into_owned();
        rest = &rest[end + 1..];
        let mut parts = header.split(' ');
        let (Some(oid), Some("blob"), Some(size)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let size: usize = size.parse().map_err(|_| "Git sent an unreadable answer.")?;
        if rest.len() < size + 1 {
            return Err("Git sent an incomplete answer.".into());
        }
        found.insert(oid.to_string(), rest[..size].to_vec());
        rest = &rest[size + 1..];
    }
    Ok(found)
}

async fn list(path_env: &OsStr, repo: &Path) -> Result<SourceListing, String> {
    let head = read_git(path_env, repo, &["rev-parse", "--verify", "HEAD^{commit}"], Vec::new(), 128)
        .await
        .map_err(|_| "This repository has no commits.".to_string())?;
    let commit = String::from_utf8_lossy(&head).trim().to_string();
    let tree = read_git(path_env, repo, &["ls-tree", "-r", "-t", "-z", &commit], Vec::new(), MAX_LIST_BYTES).await?;
    let entries = parse_tree(&tree);
    let trees: HashMap<&str, &str> =
        entries.iter().filter(|e| e.mode == "040000").map(|e| (e.path.as_str(), e.oid.as_str())).collect();
    let mut found: Vec<(&str, &str)> = entries
        .iter()
        .filter(|e| REGULAR.contains(&e.mode.as_str()))
        .filter_map(|e| {
            let folder = if e.path == "SKILL.md" { "" } else { e.path.strip_suffix("/SKILL.md")? };
            (!folder.split('/').any(|s| s == "node_modules")).then_some((folder, e.oid.as_str()))
        })
        .collect();
    // Repositories often keep one skill in several tools' folders. Identical folders are one skill, at the shortest path.
    found.sort_by_key(|(folder, _)| (folder.matches('/').count(), folder.len(), *folder));
    let mut seen = HashSet::new();
    found.retain(|(folder, _)| !matches!(trees.get(folder), Some(oid) if !seen.insert((folder.rsplit('/').next(), *oid))));
    let unlisted = found.len().saturating_sub(MAX_SKILLS);
    found.truncate(MAX_SKILLS);
    found.sort();

    let oids: Vec<&str> = found.iter().map(|(_, oid)| *oid).collect::<HashSet<_>>().into_iter().collect();
    let size = sizes(path_env, repo, &oids).await?;
    let mut budget = MAX_MANIFEST_TOTAL;
    let small: Vec<&str> = oids
        .into_iter()
        .filter(|oid| match size.get(*oid) {
            Some(n) if *n <= MAX_FILE_BYTES && *n <= budget => {
                budget -= n;
                true
            }
            _ => false,
        })
        .collect();
    let text = contents(path_env, repo, &small, MAX_MANIFEST_TOTAL as usize).await?;
    let skills = found
        .into_iter()
        .map(|(folder, oid)| {
            let bytes = text.get(oid).map(|b| &b[..b.len().min(MANIFEST_BYTES)]).unwrap_or_default();
            SourceSkill { path: folder.to_string(), manifest: String::from_utf8_lossy(bytes).into_owned() }
        })
        .collect();
    Ok(SourceListing { commit, skills, unlisted })
}

async fn read_skill(path_env: &OsStr, repo: &Path, commit: &str, path: &str) -> Result<SourceFolder, String> {
    if !is_oid(commit) {
        return Err("Not a commit".into());
    }
    let object = if path.is_empty() { commit.to_string() } else { format!("{commit}:{path}") };
    // `--end-of-options` is not needed: the object starts with a commit id.
    let tree = read_git(path_env, repo, &["ls-tree", "-r", "-z", &object], Vec::new(), MAX_LIST_BYTES).await?;
    let mut entries = parse_tree(&tree);
    // SKILL.md and top-level files first, so a big subfolder cannot use up the limits before them.
    entries.sort_by_key(|e| (e.path != "SKILL.md", e.path.contains('/')));
    let unlisted = entries.len().saturating_sub(MAX_SKILL_FILES);
    entries.truncate(MAX_SKILL_FILES);

    let regular: Vec<&TreeEntry> = entries.iter().filter(|e| REGULAR.contains(&e.mode.as_str())).collect();
    let oids: Vec<&str> = regular.iter().map(|e| e.oid.as_str()).collect::<HashSet<_>>().into_iter().collect();
    let size = sizes(path_env, repo, &oids).await?;
    let mut budget = MAX_SKILL_BYTES;
    let mut wanted = Vec::new();
    let mut asked = HashSet::new();
    for entry in &regular {
        let Some(n) = size.get(&entry.oid) else { continue };
        if *n <= MAX_FILE_BYTES && *n <= budget && asked.insert(entry.oid.as_str()) {
            budget -= n;
            wanted.push(entry.oid.as_str());
        }
    }
    let text = contents(path_env, repo, &wanted, MAX_SKILL_BYTES as usize).await?;
    let files = entries
        .iter()
        .map(|entry| {
            let bytes = text.get(&entry.oid).filter(|_| REGULAR.contains(&entry.mode.as_str()));
            InstalledFile {
                path: entry.path.clone(),
                // A file left out of the download is over the limit, and its size is not known.
                size: size.get(&entry.oid).copied().unwrap_or(MAX_FILE_BYTES + 1),
                head: bytes.map(|b| b[..b.len().min(HEAD_BYTES)].to_vec()).unwrap_or_default(),
                text: bytes.map(|b| String::from_utf8_lossy(b).into_owned()),
                symlink: entry.mode == "120000",
            }
        })
        .collect();
    Ok(SourceFolder { files, unlisted })
}

// ── commands ────────────────────────────────────────────────────

fn path_env() -> OsString {
    std::env::var_os("PATH").unwrap_or_default()
}

/// Download into a fresh folder, list it, and only then replace the earlier download.
async fn fetch_into(path_env: &OsStr, root: &Path, url: &str, transports: &[&str], limits: CloneLimits) -> Result<SourceListing, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    let kept = root.join(cache_name(url));
    // Removes itself on every way out, a cancelled call included.
    let fresh = TempDir(root.join(format!("tmp-{}", uuid::Uuid::new_v4().simple())));
    clone(path_env, url, &fresh.0, transports, limits).await?;
    let listing = list(path_env, &fresh.0).await?;
    remove_dir(&kept)?;
    std::fs::rename(&fresh.0, &kept).map_err(|e| format!("Could not keep the download: {e}"))?;
    Ok(listing)
}

struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn remove_dir(dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not remove {}: {e}", dir.display())),
        _ => Ok(()),
    }
}

/// Download a repository's newest commit and list its skills.
#[tauri::command]
pub async fn fetch_skill_source(url: String) -> Result<SourceListing, String> {
    check_url(&url)?;
    // ssh is reached only when the user's own git config rewrites https addresses to it.
    fetch_into(&path_env(), &sources_root()?, &url, &["https", "ssh"], CLONE_LIMITS).await
}

/// The skills of an earlier download, or null when there is none. No network.
#[tauri::command]
pub async fn list_skill_source(url: String) -> Result<Option<SourceListing>, String> {
    check_url(&url)?;
    let repo = sources_root()?.join(cache_name(&url));
    if !repo.is_dir() {
        return Ok(None);
    }
    list(&path_env(), &repo).await.map(Some)
}

/// The files of one skill at the commit the webview listed. No network.
#[tauri::command]
pub async fn read_source_skill(url: String, commit: String, path: String) -> Result<SourceFolder, String> {
    check_url(&url)?;
    read_skill(&path_env(), &sources_root()?.join(cache_name(&url)), &commit, &path).await
}

/// Delete a repository's download. Skills installed from it stay.
#[tauri::command]
pub async fn forget_skill_source(url: String) -> Result<(), String> {
    check_url(&url)?;
    remove_dir(&sources_root()?.join(cache_name(&url)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_https_addresses_only() {
        for ok in ["https://github.com/acme/skills", "https://git.example.com:8443/a/b/c.git", "https://host/~me/x"] {
            assert_eq!(check_url(ok), Ok(()), "{ok}");
        }
        for bad in [
            "http://github.com/a/b",
            "git@github.com:a/b",
            "ssh://git@github.com/a/b",
            "file:///etc",
            "ext::sh -c id",
            "--upload-pack=id",
            "https://",
            "https://github.com",
            "https://github.com/",
            "https://user:pw@github.com/a/b",
            "https://-oProxyCommand/a",
            "https://host:port/a",
            "https://github.com/a/../b",
            "https://github.com/a//b",
            "https://github.com/a/b?x=1",
            "https://github.com/a/b#x",
            "https://github.com/a/b c",
            "https://github.com/a/%2e%2e",
            "https://github.com/a/b\n",
            "https://gíthub.com/a/b",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }

    struct Repo(tempfile::TempDir);
    impl Repo {
        fn new() -> Self {
            let repo = Repo(tempfile::tempdir().unwrap());
            repo.git(&["init", "-q"]);
            repo.git(&["config", "uploadpack.allowFilter", "true"]);
            repo
        }
        fn git(&self, args: &[&str]) {
            let ok = std::process::Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(self.0.path())
                .status()
                .unwrap()
                .success();
            assert!(ok, "git {args:?}");
        }
        fn file(&self, path: &str, content: &[u8]) -> &Self {
            let path = self.0.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
            self
        }
        fn commit(&self) -> &Self {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-qm", "x"]);
            self
        }
        fn url(&self) -> String {
            format!("file://{}", self.0.path().display())
        }
    }

    async fn fetch(root: &Path, repo: &Repo) -> Result<SourceListing, String> {
        fetch_into(&path_env(), root, &repo.url(), &["file"], CLONE_LIMITS).await
    }
    fn paths(listing: &SourceListing) -> Vec<&str> {
        listing.skills.iter().map(|s| s.path.as_str()).collect()
    }

    #[tokio::test]
    async fn lists_skills_once_and_reads_one() {
        let repo = Repo::new();
        repo.file("skills/pdf/SKILL.md", b"---\nname: pdf\n---\n")
            .file("skills/pdf/scripts/run.sh", b"echo hi\n")
            .file("skills/pdf/big.bin", &vec![7u8; MAX_FILE_BYTES as usize + 10])
            .file(".claude/skills/pdf/SKILL.md", b"---\nname: pdf\n---\n")
            .file("node_modules/x/SKILL.md", b"no")
            .file("other/SKILL.md", b"other")
            .file("README.md", b"no skill");
        // The same folder twice: one skill.
        repo.file(".claude/skills/pdf/scripts/run.sh", b"echo hi\n")
            .file(".claude/skills/pdf/big.bin", &vec![7u8; MAX_FILE_BYTES as usize + 10])
            .commit();
        let root = tempfile::tempdir().unwrap();
        let listing = fetch(root.path(), &repo).await.unwrap();
        assert_eq!(paths(&listing), ["other", "skills/pdf"]);
        assert_eq!(listing.skills[1].manifest, "---\nname: pdf\n---\n");

        let kept = root.path().join(cache_name(&repo.url()));
        // Reading needs the repository no more.
        drop(repo);
        let folder = read_skill(&path_env(), &kept, &listing.commit, "skills/pdf").await.unwrap();
        let file = |name: &str| folder.files.iter().find(|f| f.path == name).unwrap();
        assert_eq!(file("scripts/run.sh").text.as_deref(), Some("echo hi\n"));
        assert!(file("big.bin").text.is_none() && file("big.bin").size > MAX_FILE_BYTES);
        assert_eq!(list(&path_env(), &kept).await.unwrap(), listing);
        assert!(read_skill(&path_env(), &kept, "--help", "x").await.is_err());
        assert!(read_skill(&path_env(), &kept, &listing.commit, "../x").await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_is_listed_and_never_followed() {
        let repo = Repo::new();
        repo.file("s/SKILL.md", b"s");
        std::os::unix::fs::symlink("/etc/passwd", repo.0.path().join("s/notes.md")).unwrap();
        std::os::unix::fs::symlink("s", repo.0.path().join("linked")).unwrap();
        repo.commit();
        let root = tempfile::tempdir().unwrap();
        let listing = fetch(root.path(), &repo).await.unwrap();
        assert_eq!(paths(&listing), ["s"]);
        let kept = root.path().join(cache_name(&repo.url()));
        let folder = read_skill(&path_env(), &kept, &listing.commit, "s").await.unwrap();
        let link = folder.files.iter().find(|f| f.path == "notes.md").unwrap();
        assert!(link.symlink && link.text.is_none());
    }

    #[tokio::test]
    async fn a_failed_check_keeps_the_earlier_download() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").commit();
        let root = tempfile::tempdir().unwrap();
        let first = fetch(root.path(), &repo).await.unwrap();
        repo.file("b/SKILL.md", b"b").commit();
        let none = CloneLimits { time: CLONE_LIMITS.time, disk: 0 };
        let error = fetch_into(&path_env(), root.path(), &repo.url(), &["file"], none).await.unwrap_err();
        assert!(error.contains("over 0 MB"), "{error}");
        let kept = root.path().join(cache_name(&repo.url()));
        assert_eq!(list(&path_env(), &kept).await.unwrap(), first);
        // Nothing half-downloaded is left behind.
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(paths(&fetch(root.path(), &repo).await.unwrap()), ["a", "b"]);
    }

    #[tokio::test]
    async fn a_transport_that_was_not_allowed_is_refused() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").commit();
        let root = tempfile::tempdir().unwrap();
        let error = fetch_into(&path_env(), root.path(), &repo.url(), &["https", "ssh"], CLONE_LIMITS).await.unwrap_err();
        assert!(error.contains("not allowed"), "{error}");
    }
}
