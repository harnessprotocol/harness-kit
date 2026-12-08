use serde::{Deserialize, Serialize};
use tauri::AppHandle;

// ── Harness info (returned by detect_harnesses) ─────────────
//
// Used by the Parity dashboard to detect which CLI coding harnesses are
// installed and authenticated on the machine. Split out from the (removed)
// terminal module — this has no dependency on PTY/terminal sessions.

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessInfo {
    pub id: String,
    pub name: String,
    pub command: String,
    pub available: bool,
    pub version: Option<String>,
    pub mode: Option<String>,
    pub authenticated: bool,
    pub models: Vec<String>,
    pub default_model: Option<String>,
}

/// One CLI harness the Parity dashboard can probe.
struct HarnessDefinition {
    id: &'static str,
    name: &'static str,
    /// Binaries to probe in order; the first that answers `--version` wins.
    binaries: &'static [&'static str],
    default_models: &'static [&'static str],
}

/// The Grok Build CLI (surface `grok-cli`) is the `grok` binary. It also links
/// `agent` and `cursor-agent` when those names are free, but `agent` is a
/// generic name other tools use, so it is never probed. The Grok Build desktop
/// app has no headless binary and is not listed here.
const GROK_CLI_BINARIES: &[&str] = &["grok"];

// Model lists reflect the Claude 5 / GPT-5.6 generation, current as of
// July 2026. These pickers age fast by nature — re-verify against each
// provider's current model lineup rather than assuming these stay current.
fn harness_definitions() -> Vec<HarnessDefinition> {
    vec![
        HarnessDefinition {
            id: "claude",
            name: "Claude Code",
            binaries: &["claude"],
            default_models: &[
                "claude-sonnet-5", "claude-opus-5", "claude-fable-5", "claude-haiku-4-5-20251001",
            ],
        },
        HarnessDefinition {
            id: "grok-cli",
            name: "Grok Build CLI",
            binaries: GROK_CLI_BINARIES,
            default_models: &[],
        },
        HarnessDefinition {
            id: "copilot",
            name: "GitHub Copilot",
            binaries: &["copilot"],
            default_models: &["claude-sonnet-5", "gpt-5.6"],
        },
        HarnessDefinition {
            id: "codex",
            name: "Codex CLI",
            binaries: &["codex"],
            // gpt-5.6-terra is Codex CLI's own default tier; sol/luna are the
            // higher/lower tiers of the same GPT-5.6 family.
            default_models: &["gpt-5.6-terra", "gpt-5.6-sol"],
        },
        HarnessDefinition {
            id: "opencode",
            name: "OpenCode",
            binaries: &["opencode"],
            default_models: &["anthropic/claude-sonnet-5", "openai/gpt-5.6", "ollama/qwen3-coder"],
        },
    ]
}

/// Detect available CLI harnesses (claude, grok-cli, copilot, codex, opencode).
#[tauri::command]
pub async fn detect_harnesses(app: AppHandle) -> Result<Vec<HarnessInfo>, String> {
    use tauri_plugin_shell::ShellExt;

    let mut harnesses = Vec::new();

    for def in &harness_definitions() {
        let shell = app.shell();
        // First binary that answers `--version`; if none do, report the
        // primary (first) binary as unavailable.
        let mut command = def.binaries[0];
        let mut version = None;
        let mut available = false;
        for binary in def.binaries {
            let output = shell.command(binary).args(vec!["--version"]).output().await;
            if let Ok(o) = output.as_ref() {
                if o.status.success() {
                    command = binary;
                    version = Some(String::from_utf8_lossy(&o.stdout).trim().to_string());
                    available = true;
                    break;
                }
            }
        }

        let authenticated = available;

        let models: Vec<String> = if available {
            def.default_models.iter().map(|m| m.to_string()).collect()
        } else {
            vec![]
        };
        let default_model = models.first().cloned();

        harnesses.push(HarnessInfo {
            id: def.id.to_string(),
            name: def.name.to_string(),
            command: command.to_string(),
            available,
            version,
            mode: if available {
                Some("supported".to_string())
            } else {
                None
            },
            authenticated,
            models,
            default_model,
        });
    }

    Ok(harnesses)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grok_cli_probes_only_grok() {
        let defs = harness_definitions();
        let grok = defs.iter().find(|d| d.id == "grok-cli").expect("grok-cli entry");
        assert_eq!(grok.name, "Grok Build CLI");
        assert_eq!(grok.binaries, &["grok"]);
    }

    #[test]
    fn no_harness_probes_the_generic_agent_binary() {
        assert!(harness_definitions().iter().all(|d| !d.binaries.contains(&"agent")));
    }

    #[test]
    fn no_harness_reports_the_old_or_desktop_ids() {
        assert!(harness_definitions().iter().all(|d| d.id != "cursor-agent" && d.id != "grok-build"));
    }

    #[test]
    fn every_harness_probes_at_least_one_binary() {
        assert!(harness_definitions().iter().all(|d| !d.binaries.is_empty()));
    }
}
