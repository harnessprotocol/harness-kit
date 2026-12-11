import { useRef, useEffect, useCallback } from "react";
import Editor, { loader, type OnMount, type Monaco } from "@monaco-editor/react";
import * as monacoEditor from "monaco-editor";

// @monaco-editor/react defaults to fetching its AMD loader from the jsdelivr CDN
// at runtime. Tauri's CSP (script-src 'self') blocks that cross-origin <script>
// tag, so the editor would hang forever on "Loading editor...". Pointing the
// loader at the already-bundled monaco-editor package avoids the CDN entirely.
loader.config({ monaco: monacoEditor });

// Monaco loads language workers via `new Worker(new URL(..., import.meta.url), { type: 'module' })`.
// Tauri's WKWebView rejects these module worker imports with "Importing a module script failed."
// Setting MonacoEnvironment before the editor mounts redirects worker creation to a no-op blob
// worker, which satisfies Monaco's protocol without triggering the WebView restriction.
// Basic tokenization (YAML, JSON, Markdown) still works via Monaco's synchronous tokenizers.
if (!window.MonacoEnvironment) {
  window.MonacoEnvironment = {
    getWorker(_moduleId: string, _label: string): Worker {
      const blob = new Blob(["self.onmessage=function(){};"], { type: "application/javascript" });
      return new Worker(URL.createObjectURL(blob));
    },
  };
}
import type { editor } from "monaco-editor";

const EXT_TO_LANGUAGE: Record<string, string> = {
  md: "markdown",
  py: "python",
  sh: "shell",
  bash: "shell",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  html: "html",
  htm: "html",
  css: "css",
  ts: "typescript",
  tsx: "typescriptreact",
  js: "javascript",
  jsx: "javascriptreact",
  rs: "rust",
  go: "go",
  toml: "ini",
  xml: "xml",
  sql: "sql",
  dockerfile: "dockerfile",
};

function detectLanguage(filePath: string): string {
  const name = filePath.split("/").pop() || "";
  const lower = name.toLowerCase();

  // Special filenames
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "makefile") return "makefile";

  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "plaintext";
  const ext = name.slice(dot + 1).toLowerCase();
  return EXT_TO_LANGUAGE[ext] || "plaintext";
}

// The editor theme is built from the app's colour tokens (app.css), read at run
// time, so the editor reads as part of the page in either theme and follows any
// token change. Monaco wants hex, so each token is resolved through a probe.
const HK_THEME = "hk-field";

function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

/** Resolve a CSS colour expression (tokens, color-mix) to #rrggbb or #rrggbbaa. */
function resolveColor(expression: string): string | undefined {
  const probe = document.createElement("span");
  probe.style.color = expression;
  probe.style.display = "none";
  document.documentElement.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  let channels: number[] | null = null;
  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    channels = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  } else {
    const srgb = value.match(/^color\(srgb ([^)]+)\)$/);
    if (srgb) {
      const parts = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
      channels = [parts[0] * 255, parts[1] * 255, parts[2] * 255, parts[3] ?? 1];
    }
  }
  if (!channels || channels.slice(0, 3).some((c) => Number.isNaN(c))) return undefined;
  const [r, g, b, alpha = 1] = channels;
  const hex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}${alpha < 1 ? hex(alpha * 255) : ""}`;
}

/** Define (or redefine) the editor theme from the tokens now in effect. */
function defineHarnessKitTheme(monaco: Monaco): void {
  const color = (expression: string) => resolveColor(expression);
  const fg = (expression: string) => color(expression)?.slice(1, 7);
  const mix = (token: string, percent: number) => `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;

  const rule = (token: string, expression: string, fontStyle?: string) => {
    const foreground = fg(expression);
    return foreground ? [{ token, foreground, ...(fontStyle ? { fontStyle } : {}) }] : [];
  };
  const key = "var(--accent-text)";
  const value = "var(--fg-base)";
  const number = "var(--warning-text)";
  const comment = "var(--fg-subtle)";
  const punctuation = "var(--fg-muted)";

  const colors: Record<string, string | undefined> = {
    "editor.background": color("var(--bg-surface)"),
    "editor.foreground": color("var(--fg-base)"),
    "editorGutter.background": color("var(--bg-surface)"),
    "editor.lineHighlightBackground": color(mix("--fg-base", 5)),
    "editor.lineHighlightBorder": color("transparent"),
    "editorLineNumber.foreground": color(mix("--fg-subtle", 55)),
    "editorLineNumber.activeForeground": color("var(--fg-muted)"),
    "editorCursor.foreground": color("var(--accent)"),
    "editor.selectionBackground": color(mix("--accent", 22)),
    "editor.inactiveSelectionBackground": color(mix("--accent", 11)),
    "editorIndentGuide.background1": color("var(--bg-elevated)"),
    "editorIndentGuide.activeBackground1": color(mix("--fg-subtle", 40)),
    "editorWidget.background": color("var(--bg-elevated)"),
    "scrollbarSlider.background": color(mix("--fg-base", 10)),
    "scrollbarSlider.hoverBackground": color(mix("--fg-base", 18)),
  };

  monaco.editor.defineTheme(HK_THEME, {
    base: isDark() ? "vs-dark" : "vs",
    inherit: true,
    rules: [
      ...rule("", value),
      ...rule("type", key),
      ...rule("type.yaml", key),
      ...rule("keyword", key),
      ...rule("string.key.json", key),
      ...rule("string", value),
      ...rule("string.yaml", value),
      ...rule("string.value.json", value),
      ...rule("number", number),
      ...rule("number.yaml", number),
      ...rule("keyword.yaml", number),
      ...rule("comment", comment, "italic"),
      ...rule("delimiter", punctuation),
      ...rule("operators", punctuation),
    ],
    colors: Object.fromEntries(
      Object.entries(colors).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  });
}

interface MonacoEditorProps {
  filePath: string;
  content: string;
  onChange: (value: string) => void;
  /**
   * When omitted at mount, no Cmd+S action is registered, so the keystroke bubbles
   * to the page's own window listener (Monaco swallows any chord that resolves to
   * a registered action, even one that no-ops). When provided, the latest handler
   * is called: @monaco-editor/react captures onMount once, so the action reads
   * through a ref rather than the closure from the first render.
   */
  onSave?: () => void;
  readOnly?: boolean;
}

export default function MonacoEditor({ filePath, content, onChange, onSave, readOnly = false }: MonacoEditorProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const themeRef = useRef(isDark());

  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const handleMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Pages that omit `onSave` handle Cmd+S with their own window listener;
    // registering an action here would swallow the chord. The native menu's
    // Cmd+S consumes the key before Monaco sees it and re-dispatches a keydown
    // on the focused element carrying code and keyCode (Monaco reads keyCode,
    // not key), so this action still fires; see app-menu.test.ts.
    if (onSaveRef.current) {
      editor.addAction({
        id: "harness-kit-save",
        label: "Save File",
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
        run: () => onSaveRef.current?.(),
      });
    }

    // Set initial theme
    defineHarnessKitTheme(monaco);
    monaco.editor.setTheme(HK_THEME);
  }, []);

  // Watch for dark/light mode changes via MutationObserver
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const dark = isDark();
      if (dark !== themeRef.current) {
        themeRef.current = dark;
        if (monacoRef.current) {
          defineHarnessKitTheme(monacoRef.current);
          monacoRef.current.editor.setTheme(HK_THEME);
        }
      }
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => observer.disconnect();
  }, []);

  const language = detectLanguage(filePath);

  return (
    <Editor
      height="100%"
      language={language}
      value={content}
      theme={HK_THEME}
      onChange={(value) => onChange(value ?? "")}
      beforeMount={defineHarnessKitTheme}
      onMount={handleMount}
      loading={
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          height: "100%", color: "var(--fg-subtle)", fontSize: "12px",
        }}>
          Loading editor...
        </div>
      }
      options={{
        readOnly,
        fontSize: 12,
        fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
        minimap: { enabled: false },
        lineNumbers: "on",
        wordWrap: "on",
        automaticLayout: true,
        scrollBeyondLastLine: false,
        renderLineHighlight: "line",
        padding: { top: 8 },
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        scrollbar: {
          verticalScrollbarSize: 6,
          horizontalScrollbarSize: 6,
        },
      }}
    />
  );
}
