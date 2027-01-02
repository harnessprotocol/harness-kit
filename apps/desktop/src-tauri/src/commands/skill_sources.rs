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
//! - The first attempt is anonymous: no credential helper, `.netrc`, cookie,
//!   extra header, single sign-on or ssh. Git uses the user's own sign-in only after a system dialog,
//!   which the webview can neither answer nor imitate. Otherwise a script in
//!   the webview could read any private repository that sign-in can.
//!   Redirects are not followed then, since they could lead to a repository
//!   other than the one in the dialog.
//! - The download is kept under `~/.harness/cache/sources/<hash of the address>`.
//!   Reads come from it by object id, with its remote removed, so reading never
//!   uses the network.
//! - Files are returned as text and never written here. Installing a skill goes
//!   through `apply_surface_transaction`, which has its own path rules.

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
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
    /// The id of the folder's content: another id means something in it changed.
    tree: String,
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

/// A branch or tag in plain characters, which git cannot read as an option or a range.
fn check_reference(reference: &str) -> Result<(), String> {
    let part = |s: &str| {
        !s.is_empty()
            && !s.starts_with(['.', '-'])
            && !s.ends_with('.')
            && !s.ends_with(".lock")
            && !s.contains("..")
            && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
    };
    if reference.len() > 200 || !reference.split('/').all(part) {
        return Err("This branch or tag name can't be used.".into());
    }
    Ok(())
}

/// What to download: an address, and a branch or tag unless it is the default branch.
#[derive(Debug, Clone, Deserialize)]
pub struct Source {
    url: String,
    reference: Option<String>,
}

impl Source {
    fn check(&self) -> Result<(), String> {
        check_url(&self.url)?;
        self.reference.as_deref().map_or(Ok(()), check_reference)
    }
    /// The download's folder. Neither part can hold a line break, so two sources never share one.
    fn cache_name(&self) -> String {
        let id = self.reference.as_ref().map_or(self.url.clone(), |r| format!("{}\n{r}", self.url));
        hex_digest(&id)
    }
}

fn hex_digest(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Where things are, passed in so that tests have a home of their own.
struct Places {
    path_env: OsString,
    home: PathBuf,
}

impl Places {
    fn real() -> Result<Self, String> {
        Ok(Places {
            path_env: std::env::var_os("PATH").unwrap_or_default(),
            home: dirs::home_dir().ok_or("Could not resolve home directory")?,
        })
    }
    fn downloads(&self) -> PathBuf {
        self.home.join(".harness/cache/sources")
    }
    fn download(&self, source: &Source) -> PathBuf {
        self.downloads().join(source.cache_name())
    }
    /// Present once the user allowed their sign-in for this address. No webview command can write here.
    fn sign_in(&self, url: &str) -> PathBuf {
        self.home.join(".harness/cache/sources-sign-in").join(hex_digest(url))
    }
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

/// How a download may reach the repository.
struct Access<'a> {
    /// The only transports git may use.
    transports: &'a [&'a str],
    /// Use the user's credential helpers, `.netrc` and headers.
    sign_in: bool,
}

#[derive(Debug, PartialEq)]
enum CloneError {
    /// It may work with the user's own git setup.
    NeedsSignIn,
    /// The server sends a signed-in download to another address.
    Redirected,
    Other(String),
}
impl From<String> for CloneError {
    fn from(why: String) -> Self {
        CloneError::Other(why)
    }
}

/// Set http options for every address. The exact one outranks a setting of the user's for its host.
fn http_options(cmd: &mut Command, url: &str, options: &[&str]) {
    for option in options {
        cmd.arg("-c").arg(format!("http.{option}")).arg("-c").arg(format!("http.{url}.{option}"));
    }
}

/// Take away every sign-in git would use on its own. Proxies and certificates in the user's config stay.
fn without_sign_in(cmd: &mut Command, home: &Path, url: &str, empty_home: &Path) {
    // curl reads ~/.netrc, and nothing else switches that off.
    cmd.env("HOME", empty_home).env("USERPROFILE", empty_home);
    let dotfile = home.join(".gitconfig");
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map_or(home.join(".config"), PathBuf::from).join("git/config");
    if std::env::var_os("GIT_CONFIG_GLOBAL").is_none() {
        cmd.env("GIT_CONFIG_GLOBAL", if dotfile.is_file() { dotfile } else { xdg });
    }
    // An empty value clears the list.
    cmd.args(["-c", "credential.helper="]);
    // Without emptyAuth=false, git offers the computer's own Kerberos or Windows account.
    http_options(cmd, url, &["extraHeader=", "cookieFile=", "emptyAuth=false"]);
}

fn needs_sign_in(said: &str) -> bool {
    [
        "could not read Username",
        "could not read Password",
        "Authentication failed",
        "' not found",
        "transport 'ssh' not allowed",
        "certificate",
        "error: 401",
        "error: 403",
    ]
    .iter()
    .any(|s| said.contains(s))
}

/// Download the newest commit at `url` into `dest`.
async fn clone(
    places: &Places,
    url: &str,
    reference: Option<&str>,
    dest: &Path,
    access: &Access<'_>,
    limits: CloneLimits,
    cancelled: &AtomicBool,
) -> Result<(), CloneError> {
    let path_env = &places.path_env;
    let mut cmd = git(path_env)?;
    let empty_home = TempDir(dest.with_extension("home"));
    if access.sign_in {
        cmd.env("HOME", &places.home);
        http_options(&mut cmd, url, &["followRedirects=false"]);
    } else {
        std::fs::create_dir_all(&empty_home.0).map_err(|e| e.to_string())?;
        without_sign_in(&mut cmd, &places.home, url, &empty_home.0);
    }
    cmd.args(["-c", "protocol.allow=never"]);
    for transport in access.transports {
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
    if let Some(reference) = reference {
        cmd.arg(format!("--branch={reference}"));
    }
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
        if cancelled.load(Ordering::Relaxed) {
            stop(&mut child).await;
            return Err(CloneError::Other(CANCELLED.into()));
        }
        let too_slow = started.elapsed() > limits.time;
        if too_slow || disk_use(dest) > limits.disk {
            stop(&mut child).await;
            return Err(CloneError::Other(if too_slow {
                "Downloading this repository took too long.".into()
            } else {
                format!("This repository is over {} MB.", limits.disk / 1024 / 1024)
            }));
        }
    };
    if !status.success() {
        let tail = tokio::time::timeout(Duration::from_secs(2), errors).await.ok().and_then(Result::ok).unwrap_or_default();
        let said = last_line(&tail);
        if said.contains("Remote branch") {
            return Err(CloneError::Other("This repository has no branch or tag with that name.".into()));
        }
        if access.sign_in && said.contains("returned error: 30") {
            return Err(CloneError::Redirected);
        }
        // Git asks for a sign-in both for a private repository and for one that does not exist.
        if needs_sign_in(&String::from_utf8_lossy(&tail)) {
            return Err(CloneError::NeedsSignIn);
        }
        return Err(CloneError::Other(format!("Git could not download this repository: {said}")));
    }
    if disk_use(dest) > limits.disk {
        return Err(CloneError::Other(format!("This repository is over {} MB.", limits.disk / 1024 / 1024)));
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
        return Err(CloneError::Other("Could not detach the download from its server.".into()));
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
    let root_tree = read_git(path_env, repo, &["rev-parse", "--verify", "HEAD^{tree}"], Vec::new(), 128).await?;
    let root_tree = String::from_utf8_lossy(&root_tree).trim().to_string();
    let skills = found
        .into_iter()
        .map(|(folder, oid)| {
            let bytes = text.get(oid).map(|b| &b[..b.len().min(MANIFEST_BYTES)]).unwrap_or_default();
            let tree = trees.get(folder).map_or_else(|| root_tree.clone(), |oid| oid.to_string());
            SourceSkill { path: folder.to_string(), tree, manifest: String::from_utf8_lossy(bytes).into_owned() }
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

const CANCELLED: &str = "Cancelled.";

/// Downloads that are running, by folder name, and the switch that stops each.
static RUNNING: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

/// Takes its entry out again on every way out.
struct Running(String);
impl Running {
    fn start(name: String) -> Result<(Self, Arc<AtomicBool>), String> {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        let running = running.get_or_insert_with(HashMap::new);
        if running.contains_key(&name) {
            return Err("This repository is already being downloaded.".into());
        }
        let switch = Arc::new(AtomicBool::new(false));
        running.insert(name.clone(), switch.clone());
        Ok((Running(name), switch))
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        if let Some(running) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            running.remove(&self.0);
        }
    }
}

/// Download into a fresh folder, list it, and only then replace the earlier
/// download. `ask` asks the user whether git may use their own sign-in.
async fn fetch_into<F>(places: &Places, source: &Source, anonymous: &[&str], limits: CloneLimits, ask: F) -> Result<SourceListing, String>
where
    F: std::future::Future<Output = bool>,
{
    let (_running, cancelled) = Running::start(source.cache_name())?;
    let root = places.downloads();
    std::fs::create_dir_all(&root).map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    // Removes itself on every way out, a cancelled call included.
    let fresh = TempDir(root.join(format!("tmp-{}", uuid::Uuid::new_v4().simple())));
    let allowed = places.sign_in(&source.url);
    // ssh is reached only when the user's own git config rewrites https addresses to it.
    let signed_in: Vec<&str> = anonymous.iter().copied().chain(["ssh"]).collect();
    let run = |sign_in: bool| {
        let access = Access { transports: if sign_in { &signed_in } else { anonymous }, sign_in };
        let (fresh, cancelled, reference) = (&fresh.0, &cancelled, source.reference.as_deref());
        async move {
            let first = clone(places, &source.url, reference, fresh, &access, limits, cancelled).await;
            if first != Err(CloneError::Redirected) || source.url.ends_with(".git") {
                return first;
            }
            // GitLab redirects an address without .git to the same one with it.
            remove_dir(fresh)?;
            clone(places, &format!("{}.git", source.url), reference, fresh, &access, limits, cancelled).await
        }
    };
    let mut result = run(allowed.is_file()).await;
    if result == Err(CloneError::NeedsSignIn) && !allowed.is_file() {
        if !ask.await {
            return Err("There is no public repository at this address, and Git was not allowed to use your sign-in.".into());
        }
        remove_dir(&fresh.0)?;
        result = run(true).await;
        if result.is_ok() {
            let folder = allowed.parent().expect("it is in a folder");
            std::fs::create_dir_all(folder).and_then(|()| std::fs::write(&allowed, "")).map_err(|e| e.to_string())?;
        }
    }
    result.map_err(|e| match e {
        CloneError::NeedsSignIn => "There is no repository at this address, or your Git sign-in can't read it.".to_string(),
        CloneError::Redirected => "This repository has moved. Add it by its new address.".to_string(),
        CloneError::Other(why) => why,
    })?;
    let listing = list(&places.path_env, &fresh.0).await?;
    let kept = places.download(source);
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
pub async fn fetch_skill_source(app: tauri::AppHandle, source: Source) -> Result<SourceListing, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    source.check()?;
    let url = source.url.clone();
    let ask = async move {
        let text = format!(
            "{url}\n\nGit can't read this address on its own. If the repository is private, Git can try again with the sign-in it already has on this computer.\n\nAllow this only if you asked Harness Kit to read this repository."
        );
        let dialog = app
            .dialog()
            .message(text)
            .title("Use your Git sign-in?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Use my sign-in".into(), "Don't allow".into()));
        tauri::async_runtime::spawn_blocking(move || dialog.blocking_show()).await.unwrap_or(false)
    };
    fetch_into(&Places::real()?, &source, &["https"], CLONE_LIMITS, ask).await
}

/// Stop a download. Does nothing when none is running.
#[tauri::command]
pub fn cancel_skill_source(source: Source) {
    if let Some(switch) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|r| r.get(&source.cache_name())) {
        switch.store(true, Ordering::Relaxed);
    }
}

/// The skills of an earlier download, or null when there is none. No network.
#[tauri::command]
pub async fn list_skill_source(source: Source) -> Result<Option<SourceListing>, String> {
    source.check()?;
    let places = Places::real()?;
    let repo = places.download(&source);
    if !repo.is_dir() {
        return Ok(None);
    }
    list(&places.path_env, &repo).await.map(Some)
}

/// The files of one skill at the commit the webview listed. No network.
#[tauri::command]
pub async fn read_source_skill(source: Source, commit: String, path: String) -> Result<SourceFolder, String> {
    source.check()?;
    let places = Places::real()?;
    read_skill(&places.path_env, &places.download(&source), &commit, &path).await
}

/// Delete a repository's download, and the yes to using the sign-in for it. Skills installed from it stay.
#[tauri::command]
pub async fn forget_skill_source(source: Source) -> Result<(), String> {
    source.check()?;
    let places = Places::real()?;
    let _ = std::fs::remove_file(places.sign_in(&source.url));
    remove_dir(&places.download(&source))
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

    fn path_env() -> OsString {
        std::env::var_os("PATH").unwrap_or_default()
    }
    fn at(home: &tempfile::TempDir) -> Places {
        Places { path_env: path_env(), home: home.path().to_path_buf() }
    }
    fn source(url: &str, reference: Option<&str>) -> Source {
        Source { url: url.into(), reference: reference.map(Into::into) }
    }
    async fn fetch(home: &tempfile::TempDir, repo: &Repo) -> Result<SourceListing, String> {
        fetch_into(&at(home), &source(&repo.url(), None), &["file"], CLONE_LIMITS, async { panic!("asked") }).await
    }
    fn kept(home: &tempfile::TempDir, repo: &Repo) -> PathBuf {
        at(home).download(&source(&repo.url(), None))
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
        let listing = fetch(&root, &repo).await.unwrap();
        assert_eq!(paths(&listing), ["other", "skills/pdf"]);
        assert_eq!(listing.skills[1].manifest, "---\nname: pdf\n---\n");

        let kept = kept(&root, &repo);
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
        let listing = fetch(&root, &repo).await.unwrap();
        assert_eq!(paths(&listing), ["s"]);
        let kept = kept(&root, &repo);
        let folder = read_skill(&path_env(), &kept, &listing.commit, "s").await.unwrap();
        let link = folder.files.iter().find(|f| f.path == "notes.md").unwrap();
        assert!(link.symlink && link.text.is_none());
    }

    #[tokio::test]
    async fn a_failed_check_keeps_the_earlier_download() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").commit();
        let root = tempfile::tempdir().unwrap();
        let first = fetch(&root, &repo).await.unwrap();
        repo.file("b/SKILL.md", b"b").commit();
        let none = CloneLimits { time: CLONE_LIMITS.time, disk: 0 };
        let error = fetch_into(&at(&root), &source(&repo.url(), None), &["file"], none, async { panic!("asked") }).await.unwrap_err();
        assert!(error.contains("over 0 MB"), "{error}");
        let kept = kept(&root, &repo);
        assert_eq!(list(&path_env(), &kept).await.unwrap(), first);
        // Nothing half-downloaded is left behind.
        assert_eq!(std::fs::read_dir(at(&root).downloads()).unwrap().count(), 1);
        assert_eq!(paths(&fetch(&root, &repo).await.unwrap()), ["a", "b"]);
    }

    #[tokio::test]
    async fn a_transport_that_was_not_allowed_is_refused() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").commit();
        let root = tempfile::tempdir().unwrap();
        let error = fetch_into(&at(&root), &source(&repo.url(), None), &["https"], CLONE_LIMITS, async { panic!("asked") }).await.unwrap_err();
        assert!(error.contains("not allowed"), "{error}");
    }

    #[test]
    fn accepts_plain_branch_names_only() {
        for ok in ["main", "v1.2.0", "feature/new-skills", "release+1"] {
            assert_eq!(check_reference(ok), Ok(()), "{ok}");
        }
        for bad in ["", "-x", "--upload-pack=id", "a..b", "a b", "a:b", "a^", "a~1", "@{u}", "/a", "a/", "a//b", ".a", "a.lock", "a\n"] {
            assert!(check_reference(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_branch_or_tag_is_its_own_download() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").commit();
        repo.git(&["tag", "v1"]);
        repo.git(&["checkout", "-qb", "next/one"]);
        repo.file("b/SKILL.md", b"b").commit();
        repo.git(&["checkout", "-q", "-"]);
        let home = tempfile::tempdir().unwrap();
        let get = |name: Option<&'static str>| {
            let (places, source) = (at(&home), source(&repo.url(), name));
            async move { fetch_into(&places, &source, &["file"], CLONE_LIMITS, async { false }).await }
        };
        assert_eq!(paths(&get(None).await.unwrap()), ["a"]);
        assert_eq!(paths(&get(Some("next/one")).await.unwrap()), ["a", "b"]);
        assert_eq!(paths(&get(Some("v1")).await.unwrap()), ["a"]);
        assert!(get(Some("nope")).await.unwrap_err().contains("no branch or tag"));
        assert_eq!(std::fs::read_dir(at(&home).downloads()).unwrap().count(), 3);
    }

    #[tokio::test]
    async fn only_a_changed_folder_gets_another_id() {
        let repo = Repo::new();
        repo.file("a/SKILL.md", b"a").file("b/SKILL.md", b"b").commit();
        let home = tempfile::tempdir().unwrap();
        let first = fetch(&home, &repo).await.unwrap();
        repo.file("b/run.sh", b"echo").commit();
        let second = fetch(&home, &repo).await.unwrap();
        assert_eq!(first.skills[0].tree, second.skills[0].tree);
        assert_ne!(first.skills[1].tree, second.skills[1].tree);
    }

    /// Answers every request with 401 and keeps what it was sent.
    fn private_server() -> (String, Arc<Mutex<String>>) {
        server("401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"x\"".into())
    }

    fn server(answer: String) -> (String, Arc<Mutex<String>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/team/private", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(String::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buffer = [0u8; 4096];
                let n = stream.read(&mut buffer).unwrap_or(0);
                log.lock().unwrap().push_str(&String::from_utf8_lossy(&buffer[..n]));
                let _ = stream.write_all(
                    format!("HTTP/1.1 {answer}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes(),
                );
            }
        });
        (url, seen)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_sign_in_is_used_only_after_a_yes() {
        let (url, seen) = private_server();
        let home = tempfile::tempdir().unwrap();
        let helper_ran = home.path().join("helper-ran");
        let (host, ran) = (url.rsplit_once("/team").unwrap().0, helper_ran.display());
        let cookies = home.path().join("cookies");
        std::fs::write(&cookies, "127.0.0.1\tFALSE\t/\tFALSE\t0\tmine\tyes\n").unwrap();
        // A helper for every host, one for this host as the GitHub CLI writes it, a header and a cookie file.
        std::fs::write(
            home.path().join(".gitconfig"),
            format!(
                r#"[credential]
	helper = "!f() {{ touch {ran}; echo username=u; echo password=p; }}; f"
[credential "{host}"]
	helper = "!f() {{ touch {ran}; echo username=u; echo password=p; }}; f"
[http "{host}"]
	extraHeader = X-Mine: yes
	cookieFile = {}
"#,
                cookies.display()
            ),
        )
        .unwrap();
        std::fs::write(home.path().join(".netrc"), "machine 127.0.0.1 login n password n\n").unwrap();
        let places = at(&home);
        let source = source(&url, None);

        let refused = fetch_into(&places, &source, &["http"], CLONE_LIMITS, async { false }).await.unwrap_err();
        assert!(refused.contains("not allowed to use your sign-in"), "{refused}");
        let sent = seen.lock().unwrap().clone();
        assert!(sent.contains("GET /team/private"), "{sent}");
        assert!(!sent.contains("Authorization") && !sent.contains("X-Mine") && !sent.contains("Cookie"), "{sent}");
        assert!(!helper_ran.exists());

        let failed = fetch_into(&places, &source, &["http"], CLONE_LIMITS, async { true }).await.unwrap_err();
        assert!(failed.contains("your Git sign-in can't read it"), "{failed}");
        let sent = seen.lock().unwrap().clone();
        assert!(sent.contains("Authorization") && sent.contains("X-Mine") && sent.contains("Cookie"), "{sent}");
        // A yes that led nowhere is not kept, and nothing is left behind.
        assert!(!places.sign_in(&url).exists());
        assert_eq!(std::fs::read_dir(places.downloads()).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_signed_in_download_follows_no_redirect() {
        let (target, target_saw) = private_server();
        let (url, seen) = server(format!("301 Moved\r\nLocation: {target}/info/refs?service=git-upload-pack"));
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join(".gitconfig"), "[credential]\n\thelper = \"!echo username=u; echo password=p\"\n").unwrap();
        let places = at(&home);
        let error = fetch_into(&places, &source(&url, None), &["http"], CLONE_LIMITS, async { true }).await.unwrap_err();
        assert!(error.contains("has moved"), "{error}");
        assert!(!target_saw.lock().unwrap().contains("Authorization"));
        // The same address with .git is tried, as GitLab needs.
        assert!(seen.lock().unwrap().contains("GET /team/private.git/info/refs"));
    }

    #[tokio::test]
    async fn a_download_can_be_cancelled() {
        // Accepts and never answers.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let source = source(&format!("http://{}/a/b", listener.local_addr().unwrap()), None);
        let home = tempfile::tempdir().unwrap();
        let places = at(&home);
        let stop = async {
            tokio::time::sleep(Duration::from_millis(400)).await;
            cancel_skill_source(source.clone());
        };
        let started = std::time::Instant::now();
        let (result, ()) = tokio::join!(fetch_into(&places, &source, &["http"], CLONE_LIMITS, async { true }), stop);
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(std::fs::read_dir(places.downloads()).unwrap().count(), 0);
    }
}
