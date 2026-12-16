"""Local regression tests. No personal history, network, credentials or live PRs."""
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "plugins"
INVENTORY = ROOT / "harness-share/skills/harness-export/scripts/mcp_inventory.py"
GUARD = ROOT / "merge-pr/skills/merge-pr/scripts/guard.py"
STATS = ROOT / "stats/scripts/generate_dashboard.py"


class SafetyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {"PATH": str(self.root) + os.pathsep + os.environ["PATH"],
                    "HOME": tmp.name, "GIT_CONFIG_NOSYSTEM": "1", "TMPDIR": tmp.name}

    def call(self, *args, ok=True):
        result = subprocess.run(args, cwd=self.root, env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        self.assertNotIn("PRIVATE_VALUE", result.stdout + result.stderr)
        return result.stdout.strip()

    def test_export_inventory(self):
        (self.root / ".mcp.json").write_text(json.dumps({"mcpServers": {"db": {
            "args": ["PRIVATE_VALUE"], "env": {"PASSWORD": "PRIVATE_VALUE"},
            "headers": {"Authorization": "PRIVATE_VALUE"}, "command": "PRIVATE_VALUE"}}}))
        (self.root / "opencode.jsonc").write_text(
            '// project\n{"mcp":{"servers":{"db":{"url":"https://example.org/PRIVATE_VALUE",},},},}')
        paths = [".mcp.json", "opencode.jsonc"]
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY)), paths)
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY, *paths)),
                         {path: ["db"] for path in paths})
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY, paths[0])),
                         {paths[0]: ["db"]})

    def test_opencode_named_servers(self):
        path = "opencode.json"
        (self.root / path).write_text('{"mcp":{"servers":{"type":"local","command":["PRIVATE_VALUE"]}}}')
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY, path)), {path: ["servers"]})

    def test_export_profile_example(self):
        skill = (INVENTORY.parent.parent / "SKILL.md").read_text()
        examples = re.findall(r"```yaml\n(.*?)\n```", skill, re.S)
        self.assertRegex(examples[0], r"(?m)^metadata:\n  name: .+\n  description: .+")
        self.assertIn("${DB_CONNECTION_STRING}", examples[1])
        self.assertIn("name: DB_CONNECTION_STRING", examples[2])
        self.assertIn("sensitive: true", examples[2])

    def test_export_invalid_sources(self):
        path = self.root / ".mcp.json"
        path.write_text('{"PRIVATE_VALUE":')
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY)), [path.name])
        self.call(sys.executable, INVENTORY, path.name, ok=False)
        self.call(sys.executable, INVENTORY, "../.mcp.json", ok=False)
        (self.root / "opencode.json").symlink_to(path)
        self.call(sys.executable, INVENTORY, "opencode.json", ok=False)

    @unittest.skipUnless(sys.version_info >= (3, 11), "tomllib")
    def test_export_toml(self):
        (self.root / ".grok").mkdir()
        path = ".grok/config.toml"
        (self.root / path).write_text('[mcp_servers.db]\ncommand = "PRIVATE_VALUE"\n')
        self.assertEqual(json.loads(self.call(sys.executable, INVENTORY, path)), {path: ["db"]})

    def test_merge_guard(self):
        # Real local Git for branch, remotes and cleanliness. Stub gh and trap writes.
        repo = self.root / "repo"
        self.call("git", "init", "-b", "feature", "repo")
        self.root = repo
        self.call("git", "-c", "user.name=Fixture", "-c", "user.email=test@example.org",
                  "commit", "--allow-empty", "-m", "test")
        self.call("git", "remote", "add", "origin", "git@github.com:org/repo.git")
        sha = self.call("git", "rev-parse", "HEAD")
        base = "1" * 40
        for tool, body in [
            ("gh", 'cat ../fixture'),
            ("git", 'case "$1" in fetch|push|rebase) echo "$1" >> ../writes; exit 1;; esac\n'
                    'PATH=${PATH#*:}; exec git "$@"'),
        ]:
            stub = repo.parent / tool
            stub.write_text("#!/bin/sh\n" + body + "\n")
            stub.chmod(0o700)

        def fixture(branch="feature", head=sha, owner="org/repo"):
            (repo.parent / "fixture").write_text(json.dumps({
                "state": "open", "number": 12,
                "base": {"ref": "main", "sha": base, "repo": {"full_name": "org/repo"}},
                "head": {"ref": branch, "sha": head,
                         "repo": {"full_name": owner, "default_branch": "main"}}}))

        sync = [sys.executable, GUARD, "sync", "org/repo", "12", "--head", sha, "--base", base]
        fixture(branch="different")
        self.call(*sync, ok=False)
        fixture(head="2" * 40)
        self.call(*sync, ok=False)
        fixture(owner="fork/repo")
        self.call(*sync, ok=False)
        fixture()
        self.call(sys.executable, GUARD, "verify", "org/repo", "12")
        self.call(*sync[:-2], ok=False)
        self.call("git", "remote", "set-url", "--push", "origin", "https://github.com/org/other")
        self.call(*sync, ok=False)
        self.call("git", "remote", "set-url", "--push", "origin", "https://github.com/org/repo")
        (repo / "dirty").touch()
        self.call(*sync, ok=False)
        self.assertFalse((repo.parent / "writes").exists())
        self.assertEqual(self.call("git", "rev-parse", "HEAD"), sha)

        # Exercise the write path with all mutations stubbed, including a moving PR tip.
        (repo / "dirty").unlink()
        (repo.parent / "git").write_text('''#!/bin/sh
case "$1" in
    fetch) exit 0 ;;
    rev-parse) if [ "$2" = FETCH_HEAD ]; then echo "$BASE"; exit 0; fi ;;
    merge-base) exit 1 ;;
    rebase) if [ -n "$MOVE" ]; then cp ../changed ../fixture; fi; exit 0 ;;
    push) echo "$@" > ../writes; exit 0 ;;
esac
PATH=${PATH#*:}; exec git "$@"
''')
        self.env["BASE"] = base
        self.env["MOVE"] = "1"
        fixture(head="3" * 40)
        (repo.parent / "fixture").rename(repo.parent / "changed")
        fixture()
        self.call(*sync, ok=False)
        self.assertFalse((repo.parent / "writes").exists())
        fixture()
        self.env.pop("MOVE")
        self.call(*sync)
        self.assertEqual((repo.parent / "writes").read_text().strip(),
                         f"push --no-follow-tags --force-with-lease=refs/heads/feature:{sha} origin {sha}:refs/heads/feature")

    def test_private_offline_report(self):
        project = self.root / "projects/-private-home-Widget"
        project.mkdir(parents=True)
        (project / "fixture.jsonl").write_text(json.dumps({
            "type": "assistant", "timestamp": "2020-12-14T14:00:00.000Z",
            "sessionId": "private-session", "message": {
                "model": "claude-sonnet-4-6", "usage": {"input_tokens": 33, "output_tokens": 19},
                "content": [{"type": "text", "text": "PRIVATE_VALUE"}]}}) + "\n")
        (self.root / "history.jsonl").write_text(json.dumps({
            "sessionId": "private-session", "project": r"C:\private-folder\Widget"}))
        args = [sys.executable, STATS, "--no-open", "--claude-dir", self.root,
                "--start", "2020-12-13", "--end", "2020-12-15"]
        output = self.root / "custom.html"
        output.touch(mode=0o644)
        for extra in ([], ["--output", output]):
            summary = json.loads(self.call(*args, *extra))
            self.assertEqual(summary["totalOutputTokens"], 19)
            path = Path(summary["outputPath"])
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            html = path.read_text()
            self.assertIn("Widget", html)
            self.assertIn("default-src 'none'", html)
            self.assertIn("Chart.js v4.4.0", html)
            self.assertIn("Permission is hereby granted", html)
            for value in ("PRIVATE_VALUE", "private-folder", "/private/home", "private-session",
                          "/*__CHART_JS__*/", "sourceMappingURL", "<script src="):
                self.assertNotIn(value, html)
        chart = ROOT / "stats/assets/vendor/chart.umd.js"
        self.assertEqual(hashlib.sha256(chart.read_bytes()).hexdigest(),
                         "321e3a3fa98da4aaa957d10be57cbb514de0989eed8f9d726b5d05902cd01904")


if __name__ == "__main__":
    unittest.main()
