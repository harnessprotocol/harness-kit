// Patterns that judge one command or one line of code. Every gap is bounded, so a long
// line cannot cause backtracking.

/** Flags that turn off an AI coding CLI's permission checks. */
const BYPASS_FLAG =
  /--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|--allow-dangerously-skip-permissions\b|--permission-mode[=\s'",]{1,5}bypassPermissions\b|--approval-mode[=\s'",]{1,5}yolo\b|--trust-all-tools\b/i;
const YOLO = /--yolo\b/;
const YOLO_CLI = /\b(?:gemini|codex|cursor-agent|copilot)\b/i;

export function disablesAgentChecks(line: string): boolean {
  return BYPASS_FLAG.test(line) || (YOLO.test(line) && YOLO_CLI.test(line));
}

const PIPE_FROM_RISKY_HOST =
  /\b(?:curl|wget)\b[^\n|]{0,300}?(?:https?:\/\/\d{1,3}(?:\.\d{1,3}){3}\b|http:\/\/(?!localhost|127\.)|pastebin\.com|transfer\.sh|0x0\.st|ngrok|trycloudflare\.com)[^\n|]{0,300}\|\s{0,5}(?:sudo\s{1,5})?(?:ba|z|da)?sh\b/i;
const DECODE_THEN_RUN =
  /\bbase64\s{1,5}(?:-d|-D|--decode)\b[^\n|]{0,300}\|\s{0,5}(?:sudo\s{1,5})?(?:ba|z|da)?sh\b/i;

/** A command that is harmful whatever triggers it. */
export function isHostileCommand(command: string): boolean {
  return PIPE_FROM_RISKY_HOST.test(command) || DECODE_THEN_RUN.test(command) || disablesAgentChecks(command);
}

export const PUBLISH_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s{1,5}publish\b|\btwine\s{1,5}upload\b/i;
export const REGISTRY_TOKEN = /\bNPM_TOKEN\b|\bNODE_AUTH_TOKEN\b|\b_authToken\b|\.npmrc\b|\.pypirc\b|\bPYPI_TOKEN\b|\bTWINE_PASSWORD\b/;
