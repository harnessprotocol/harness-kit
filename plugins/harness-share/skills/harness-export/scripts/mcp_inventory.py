"""List approved project MCP sources or server names, never server configuration."""
import argparse
import json
from pathlib import Path
import re
import sys


SOURCES = dict.fromkeys([
    ".mcp.json", ".cursor/mcp.json", ".devin/mcp_config.json", ".gemini/settings.json",
    ".junie/mcp/mcp.json", ".agents/mcp_config.json", ".kiro/settings/mcp.json",
    ".qwen/settings.json",
], "mcpServers")
SOURCES.update({
    ".vscode/mcp.json": "servers", "opencode.json": "mcp", "opencode.jsonc": "mcp",
    "kilo.json": "mcp", "kilo.jsonc": "mcp", ".kilo/kilo.jsonc": "mcp",
    ".zed/settings.json": "context_servers", ".grok/config.toml": "mcp_servers",
    ".amp/settings.json": "amp.mcpServers",
})


def source_path(name):
    path = Path(name)
    if path.is_symlink() or any(p.is_symlink() for p in path.parents):
        return None
    return path if path.is_file() else None


def parse_jsonc(text):
    # Keep quoted strings intact, including URLs, escapes and comment-like text.
    string = r'"(?:[^"\\]|\\.)*"'
    text = re.sub(string + r"|//[^\r\n]*|/\*.*?\*/",
                  lambda m: m[0] if m[0].startswith('"') else " ", text, flags=re.S)
    return json.loads(re.sub(string + r"|,(?=\s*[}\]])",
                             lambda m: m[0] if m[0] != "," else "", text))


def inventory(name):
    path = source_path(name)
    if not path or path.stat().st_size > 2_000_000:
        raise ValueError
    text = path.read_text(encoding="utf-8-sig")
    if name.endswith(".toml"):
        import tomllib
        config = tomllib.loads(text)
    else:
        config = parse_jsonc(text)
    servers = config.get(SOURCES[name], {})
    if name.startswith("opencode.") and "servers" in servers:
        nested = servers["servers"]
        # A v1 server can itself be named "servers".
        if nested.get("type") not in ("local", "remote"):
            servers = nested
    if name.startswith(".amp/") and "amp" in config and "amp.mcpServers" not in config:
        servers = config["amp"].get("mcpServers", {})
    if not isinstance(servers, dict):
        raise ValueError
    names = []
    for key, value in servers.items():
        if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}", key) or not isinstance(value, dict):
            raise ValueError
        names.append(key)
    return sorted(names)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", nargs="*")
    args = parser.parse_args()
    try:
        if args.sources:
            if any(name not in SOURCES for name in args.sources):
                raise ValueError
            print(json.dumps({name: inventory(name) for name in args.sources}))
        else:
            print(json.dumps([name for name in SOURCES if source_path(name)]))
    except (ValueError, TypeError, AttributeError, OSError, ImportError, RecursionError):
        sys.exit("Cannot safely inventory the selected files. Skip MCP discovery.")
