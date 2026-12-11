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

// Editor themes in the app's own colours (app.css --bg-surface, --fg-*, --accent-text),
// so the editor reads as part of the page rather than a stock panel set into it.
// Monaco takes hex only, so the values are copied from app.css; keep them in step.
const HK_DARK = "hk-field-dark";
const HK_LIGHT = "hk-field-light";

function defineHarnessKitThemes(monaco: Monaco): void {
  monaco.editor.defineTheme(HK_DARK, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "", foreground: "EAF3E6" },
      { token: "type", foreground: "C6F06A" },
      { token: "keyword", foreground: "C6F06A" },
      { token: "string.key.json", foreground: "C6F06A" },
      { token: "string", foreground: "A9D7B4" },
      { token: "string.value.json", foreground: "A9D7B4" },
      { token: "string.yaml", foreground: "A9D7B4" },
      { token: "type.yaml", foreground: "C6F06A" },
      { token: "number.yaml", foreground: "E0C27A" },
      { token: "keyword.yaml", foreground: "E0C27A" },
      { token: "number", foreground: "E0C27A" },
      { token: "comment", foreground: "6F8577", fontStyle: "italic" },
      { token: "delimiter", foreground: "93A89A" },
      { token: "operators", foreground: "93A89A" },
    ],
    colors: {
      "editor.background": "#0D1812",
      "editor.foreground": "#EAF3E6",
      "editorGutter.background": "#0D1812",
      "editor.lineHighlightBackground": "#14241B",
      "editor.lineHighlightBorder": "#00000000",
      "editorLineNumber.foreground": "#3E5446",
      "editorLineNumber.activeForeground": "#A9BCAE",
      "editorCursor.foreground": "#C6F06A",
      "editor.selectionBackground": "#2F7D4466",
      "editor.inactiveSelectionBackground": "#2F7D4433",
      "editorIndentGuide.background1": "#1B2E22",
      "editorIndentGuide.activeBackground1": "#2A4233",
      "editorWidget.background": "#17261D",
      "scrollbarSlider.background": "#EAF3E61A",
      "scrollbarSlider.hoverBackground": "#EAF3E62E",
    },
  });
  monaco.editor.defineTheme(HK_LIGHT, {
    base: "vs",
    inherit: true,
    rules: [
      { token: "", foreground: "0F1F15" },
      { token: "type", foreground: "0B6537" },
      { token: "keyword", foreground: "0B6537" },
      { token: "string.key.json", foreground: "0B6537" },
      { token: "string", foreground: "3D5A47" },
      { token: "string.value.json", foreground: "3D5A47" },
      { token: "string.yaml", foreground: "3D5A47" },
      { token: "type.yaml", foreground: "0B6537" },
      { token: "number.yaml", foreground: "8A5A00" },
      { token: "keyword.yaml", foreground: "8A5A00" },
      { token: "number", foreground: "8A5A00" },
      { token: "comment", foreground: "6E7F73", fontStyle: "italic" },
      { token: "delimiter", foreground: "526359" },
      { token: "operators", foreground: "526359" },
    ],
    colors: {
      "editor.background": "#FFFFFF",
      "editor.foreground": "#0F1F15",
      "editorGutter.background": "#FFFFFF",
      "editor.lineHighlightBackground": "#F2F5F0",
      "editor.lineHighlightBorder": "#00000000",
      "editorLineNumber.foreground": "#A3B1A8",
      "editorLineNumber.activeForeground": "#43544A",
      "editorCursor.foreground": "#0F7A45",
      "editor.selectionBackground": "#0F7A4529",
      "editor.inactiveSelectionBackground": "#0F7A4514",
      "editorIndentGuide.background1": "#E6ECE3",
      "editorIndentGuide.activeBackground1": "#CBD6C6",
      "editorWidget.background": "#F2F5F0",
      "scrollbarSlider.background": "#0F1F151A",
      "scrollbarSlider.hoverBackground": "#0F1F152E",
    },
  });
}

function getMonacoTheme(): string {
  return document.documentElement.classList.contains("dark") ? HK_DARK : HK_LIGHT;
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
  const themeRef = useRef(getMonacoTheme());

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
    monaco.editor.setTheme(getMonacoTheme());
  }, []);

  // Watch for dark/light mode changes via MutationObserver
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const newTheme = getMonacoTheme();
      if (newTheme !== themeRef.current) {
        themeRef.current = newTheme;
        if (monacoRef.current) {
          monacoRef.current.editor.setTheme(newTheme);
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
      theme={getMonacoTheme()}
      onChange={(value) => onChange(value ?? "")}
      beforeMount={defineHarnessKitThemes}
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
