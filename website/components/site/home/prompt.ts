/** The setup prompt a visitor pastes into their coding agent. Every command here must exist in the CLI. */
export const SETUP_PROMPT = `Set up harness-kit for me. Do not write or change any file until I approve it.

1. Install the CLI with: npm install -g @harnessprotocol/cli
   It needs Node.js 24. If I have an older version, tell me, and offer
   https://harnesskit.ai/docs/getting-started/installation instead.
   Then run harness-kit --version and tell me the result.
2. In this project, run harness-kit detect and tell me which AI coding tools you found.
3. Run harness-kit import --dry-run. Summarize the MCP servers, skills,
   instructions and permissions it found, and point out anything that differs
   between tools.
4. Wait for my approval, then run harness-kit import.
5. Run harness-kit compile --target <tools> --dry-run, where <tools> is a
   comma-separated list of what step 2 found. If it found none, ask me which
   to use. Walk me through each file it would change, and wait again before
   running the same command without --dry-run.
6. Never print secret values. Refer to environment variables by name.`;
