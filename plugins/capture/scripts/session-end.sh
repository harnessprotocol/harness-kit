#!/usr/bin/env bash
# session-end.sh — Automatic session capture hook for Claude Code
#
# Runs from hooks/hooks.json when a session ends, only if HARNESS_CAPTURE_AUTO=1. Reads transcript, runs a reflection prompt via Claude,
# and writes a staging file to HARNESS_CAPTURE_DIR/staging/ for later review.
#
# Safety features:
#   1. Anti-recursion: exits immediately if CLAUDE_HOOK_PROCESSING is set
#   2. Rate limiting: configurable (default 3/hour, 10/day)
#   3. CWD filter: optional — only process sessions from matching directories
#   4. Message threshold: skips trivial sessions (< 3 user messages)
#   5. Background processing: hook returns immediately, work runs async
#
# Environment variables:
#   HARNESS_CAPTURE_AUTO           Set to 1 to turn automatic capture on (default: off)
#   HARNESS_CAPTURE_DIR            Capture output directory (default: $HOME/.claude/capture)
#                                  Staging files written to $HARNESS_CAPTURE_DIR/staging/
#   HARNESS_CAPTURE_CWD_FILTER     Only process sessions where CWD contains this string
#                                  (default: empty = process all sessions)
#   HARNESS_CAPTURE_PROMPT_FILE    Path to the reflection prompt markdown file
#                                  (default: same directory as this script / session-reflection-prompt.md)
#   HARNESS_CAPTURE_MAX_PER_HOUR   Max captures per hour (default: 3)
#   HARNESS_CAPTURE_MAX_PER_DAY    Max captures per day (default: 10)

# ── 0. Opt-in ───────────────────────────────────────────────────────────────
if [ "${HARNESS_CAPTURE_AUTO:-}" != "1" ]; then
    exit 0
fi

# ── 1. Anti-recursion guard ─────────────────────────────────────────────────
if [ -n "$CLAUDE_HOOK_PROCESSING" ]; then
    exit 0
fi

# ── 2. Parse hook input ─────────────────────────────────────────────────────
INPUT=$(cat)
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // empty')
TRANSCRIPT=$(echo "$INPUT" | jq -r '.transcript_path // empty')
CWD=$(echo "$INPUT" | jq -r '.cwd // empty')

# ── 3. Configuration ─────────────────────────────────────────────────────────
CAPTURE_DIR="${HARNESS_CAPTURE_DIR:-$HOME/.claude/capture}"
LOG_FILE="$CAPTURE_DIR/session_processing.log"
RATE_FILE="$CAPTURE_DIR/rate_limiter.json"
STAGING_DIR="$CAPTURE_DIR/staging"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"
PROMPT_FILE="${HARNESS_CAPTURE_PROMPT_FILE:-$SCRIPT_DIR/session-reflection-prompt.md}"
MAX_PER_HOUR="${HARNESS_CAPTURE_MAX_PER_HOUR:-3}"
MAX_PER_DAY="${HARNESS_CAPTURE_MAX_PER_DAY:-10}"

# ── 4. CWD filter (optional) ────────────────────────────────────────────────
if [ -n "${HARNESS_CAPTURE_CWD_FILTER:-}" ]; then
    if [[ "$CWD" != *"$HARNESS_CAPTURE_CWD_FILTER"* ]]; then
        exit 0
    fi
fi

# ── 5. Transcript check ─────────────────────────────────────────────────────
if [ -z "$TRANSCRIPT" ] || [ ! -s "$TRANSCRIPT" ]; then
    exit 0
fi

# Skip trivial sessions (< 3 user messages)
# Tool results, injected context and the output of slash commands are also "user" entries.
# Recent versions mark the source in origin.kind. Older ones need the text checked.
JQ_TEXT='def text: .message.content? | if type == "array" then map(select(.type == "text") | .text) | join(" ")
        elif type == "string" then . else "" end;
    def typed: .type == "user" and ((.origin.kind? // "human") == "human")
        and (text | test("^(<local-command-|<bash-std|<task-notification>|\\[Request interrupted)") | not)
        and (.origin.kind? != null or (text | startswith("<command-name>") | not));
    select((.isMeta | not) and (.isSidechain | not) and text != "")'
MSG_COUNT=$(jq -r "$JQ_TEXT"' | select(typed) | 1' "$TRANSCRIPT" 2>/dev/null | wc -l | tr -d ' ')
if [ "${MSG_COUNT:-0}" -lt 3 ]; then
    mkdir -p "$CAPTURE_DIR"
    echo "[$(date)] Skip: trivial session $SESSION_ID (${MSG_COUNT} user msgs)" >> "$LOG_FILE" 2>/dev/null || true
    exit 0
fi

# ── 6. Rate limiting ────────────────────────────────────────────────────────
NOW=$(date +%s)
TODAY=$(date +%Y-%m-%d)
CURRENT_HOUR=$((NOW / 3600))

HOUR_SESSIONS=0
HOUR_EPOCH=0
DAY_SESSIONS=0
LAST_DAY=""

if [ -f "$RATE_FILE" ] && command -v jq &>/dev/null; then
    HOUR_SESSIONS=$(jq -r '.hourSessions // 0' "$RATE_FILE" 2>/dev/null || echo 0)
    HOUR_EPOCH=$(jq -r '.hourEpoch // 0' "$RATE_FILE" 2>/dev/null || echo 0)
    DAY_SESSIONS=$(jq -r '.daySessions // 0' "$RATE_FILE" 2>/dev/null || echo 0)
    LAST_DAY=$(jq -r '.lastDay // ""' "$RATE_FILE" 2>/dev/null || echo "")
fi

# Reset if new hour or new day
STORED_HOUR=$((HOUR_EPOCH / 3600))
[ "$STORED_HOUR" -ne "$CURRENT_HOUR" ] && HOUR_SESSIONS=0
[ "$LAST_DAY" != "$TODAY" ] && DAY_SESSIONS=0

mkdir -p "$CAPTURE_DIR"

if [ "$HOUR_SESSIONS" -ge "$MAX_PER_HOUR" ]; then
    echo "[$(date)] Rate limit (hourly $HOUR_SESSIONS/$MAX_PER_HOUR): skipping $SESSION_ID" >> "$LOG_FILE" 2>/dev/null || true
    exit 0
fi
if [ "$DAY_SESSIONS" -ge "$MAX_PER_DAY" ]; then
    echo "[$(date)] Rate limit (daily $DAY_SESSIONS/$MAX_PER_DAY): skipping $SESSION_ID" >> "$LOG_FILE" 2>/dev/null || true
    exit 0
fi

# Increment rate counters
NEW_HOUR=$((HOUR_SESSIONS + 1))
NEW_DAY=$((DAY_SESSIONS + 1))
printf '{"hourSessions":%d,"hourEpoch":%d,"daySessions":%d,"lastDay":"%s"}\n' \
    "$NEW_HOUR" "$NOW" "$NEW_DAY" "$TODAY" > "$RATE_FILE" 2>/dev/null || true

echo "[$(date)] Queuing session $SESSION_ID (h:$NEW_HOUR/$MAX_PER_HOUR d:$NEW_DAY/$MAX_PER_DAY)" >> "$LOG_FILE" 2>/dev/null || true

# ── 7. Background processing ────────────────────────────────────────────────
# Values go in as environment variables, so that nothing in a path is run as code.
# CLAUDE_HOOK_PROCESSING=1 prevents recursion if the spawned claude process
# triggers this hook again.

export TRANSCRIPT LOG_FILE PROMPT_FILE STAGING_DIR SESSION_ID
export JQ_CONVERSATION="$JQ_TEXT"' | select(.type == "assistant" or typed) | "[" + (.type | ascii_upcase) + "] " + text'

nohup bash -c '
    # Unset CLAUDECODE so the child claude process is not blocked by the
    # "running inside Claude Code" check that the CLI enforces.
    unset CLAUDECODE

    # Find claude binary
    CLAUDE_BIN=$(command -v claude 2>/dev/null)
    if [ -z "$CLAUDE_BIN" ] || [ ! -x "$CLAUDE_BIN" ]; then
        echo "[$(date)] claude binary not found, skipping $SESSION_ID" >> "$LOG_FILE"
        exit 0
    fi

    if [ ! -f "$PROMPT_FILE" ]; then
        echo "[$(date)] Prompt file not found: $PROMPT_FILE, skipping $SESSION_ID" >> "$LOG_FILE"
        exit 0
    fi

    # Extract conversation text (user + assistant messages, max 30k chars)
    CONVERSATION=$(jq -r "$JQ_CONVERSATION" "$TRANSCRIPT" 2>/dev/null | head -c 30000)

    if [ -z "$CONVERSATION" ]; then
        echo "[$(date)] No conversation content in $SESSION_ID" >> "$LOG_FILE"
        exit 0
    fi

    CURRENT_DATE=$(date +%Y-%m-%d)
    CURRENT_TIME=$(date +%H:%M)
    mkdir -p "$STAGING_DIR"
    STAGING_FILE="$STAGING_DIR/${SESSION_ID}.md"

    # A resumed session ends again under the same ID. Keep its last good summary if this run fails.
    TEMP_ERR=$(mktemp)
    TEMP_OUT=$(mktemp "$STAGING_DIR/.tmp.XXXXXX")
    trap "rm -f \"\$TEMP_ERR\" \"\$TEMP_OUT\"" EXIT

    EXIT_CODE=0
    {
        echo "Today'\''s date: $CURRENT_DATE"
        echo "Current time: $CURRENT_TIME"
        echo ""
        echo "## Conversation Transcript"
        echo ""
        echo "$CONVERSATION"
        echo ""
        echo "---"
        echo ""
        cat "$PROMPT_FILE"
    } | CLAUDE_HOOK_PROCESSING=1 "$CLAUDE_BIN" -p \
        --model haiku \
        --max-turns 1 \
        --output-format text \
        > "$TEMP_OUT" 2>"$TEMP_ERR" || EXIT_CODE=$?

    if [ "$EXIT_CODE" -eq 0 ] && [ -s "$TEMP_OUT" ] && mv "$TEMP_OUT" "$STAGING_FILE"; then
        echo "[$(date)] Done $SESSION_ID: wrote $STAGING_FILE" >> "$LOG_FILE"
    else
        echo "[$(date)] Done $SESSION_ID: exit=$EXIT_CODE" >> "$LOG_FILE"
        head -3 "$TEMP_ERR" >> "$LOG_FILE" 2>/dev/null || true
    fi
' > /dev/null 2>&1 &

exit 0
