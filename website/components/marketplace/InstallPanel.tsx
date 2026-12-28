'use client';

import { useCallback, useEffect, useState } from 'react';
import type { InstallSpec } from '@/lib/index-api/install';
import { TOOLS, recipeFor } from '@/lib/index-api/recipes';
import type { Block, Recipe, Tool } from '@/lib/index-api/recipes';

// The agent prompt, then a tool picker with that tool's commands (specs/marketplace-install).
// Type is 14px, 13px for code, 12px for meta. Logo tiles are 32 or 40px with the glyph at 5/8.

const KEY = 'harness-kit:install-tool';

/** The visitor's tool, remembered between items. */
export function useInstallTool(): [Tool, (id: string) => void] {
  const [id, setId] = useState(TOOLS[0]!.id);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(KEY);
      if (saved && TOOLS.some((t) => t.id === saved)) setId(saved);
    } catch {
      // Storage blocked: keep the default.
    }
  }, []);
  const pick = useCallback((next: string) => {
    setId(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Storage blocked: the pick lasts for this page only.
    }
  }, []);
  return [TOOLS.find((t) => t.id === id) ?? TOOLS[0]!, pick];
}

export function ToolMark({ tool, size = 32 }: { tool: Tool; size?: 32 | 40 }) {
  const glyph = (size * 5) / 8;
  const src = tool.logo ? `/tool-logos/${tool.logo}.svg` : null;
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-lg text-fd-foreground"
      style={{ width: size, height: size, background: 'var(--bg-base)' }}
    >
      {src === null ? (
        <span className="font-display" style={{ fontSize: glyph * 0.8 }}>{tool.name[0]}</span>
      ) : tool.mono ? (
        // Single-colour art is painted with the text colour so it reads on both themes.
        <span style={{ width: glyph, height: glyph, background: 'currentColor', mask: `url(${src}) center / contain no-repeat`, WebkitMask: `url(${src}) center / contain no-repeat` }} />
      ) : (
        <img src={src} alt="" width={glyph} height={glyph} />
      )}
    </span>
  );
}

export function CopyButton({ text, label = 'Copy', what }: { text: string; label?: string; what?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={what ? `${copied ? 'Copied' : label} ${what}` : undefined}
      className="h-9 shrink-0 cursor-pointer rounded-[10px] px-3.5 text-sm text-fd-foreground outline-none transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-fd-primary"
      style={{ background: 'var(--bg-elevated)' }}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </button>
  );
}

const card = { background: 'var(--bg-surface)' };
const well = { background: 'var(--bg-base)' };
const code = 'm-0 border-0 whitespace-pre-wrap break-words rounded-[10px] px-4 py-3.5 font-mono text-[13px] leading-6 text-fd-foreground';

function BlockView({ block }: { block: Block }) {
  // A block with only a title is a note about the recipe.
  if (!block.code && !block.link) return <p className="m-0 text-sm text-fd-muted-foreground">{block.title}</p>;
  return (
    <div>
      <div className="mb-2 flex min-h-9 items-center justify-between gap-3">
        <h4 className="m-0 text-sm font-semibold text-fd-foreground">{block.title}</h4>
        {block.code && <CopyButton key={block.code} text={block.code} what={block.title} />}
      </div>
      {block.link && (
        <a
          href={block.link.href}
          target={block.link.href.startsWith('https:') ? '_blank' : undefined}
          rel="noreferrer"
          className="inline-flex h-11 items-center rounded-[10px] px-4 text-sm font-semibold no-underline outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-fd-primary"
          style={{ background: 'var(--site-lime)', color: 'var(--site-on-lime)' }}
        >
          {block.link.label}
        </a>
      )}
      {block.code && (
        <pre className={code} style={well}>
          {block.shell
            ? block.code.split('\n').map((line, i) => (
                <div key={i} className="pl-[2ch] -indent-[2ch]">
                  <span className="select-none text-fd-muted-foreground" aria-hidden="true">$ </span>
                  {line}
                </div>
              ))
            : block.code}
        </pre>
      )}
      {block.target && block.code && block.shell && (
        <p className="mb-0 mt-2 text-xs leading-5 text-fd-muted-foreground">
          Goes in <span className="break-all font-mono">{block.target}</span>
          {block.targetWhen && ` ${block.targetWhen}`}
        </p>
      )}
      {block.note && <p className="mb-0 mt-2 text-xs leading-5 text-fd-muted-foreground">{block.note}</p>}
    </div>
  );
}

export interface InstallPanelProps {
  spec: InstallSpec;
  tool: Tool;
  onTool: (id: string) => void;
  /** A further way in that only this page knows about, by tool id. */
  extra?: Partial<Record<string, Block>>;
}

export function InstallPanel({ spec, tool, onTool, extra }: InstallPanelProps) {
  const recipeOf = (t: Tool): Recipe => {
    const base = recipeFor(spec, t);
    const more = extra?.[t.id];
    return more ? { ...base, method: 'One-click link', blocks: [more, ...base.blocks] } : base;
  };
  const recipe = recipeOf(tool);
  return (
    <div className="flex flex-col gap-4">
      {recipe.prompt && (
        <div className="rounded-[14px] p-4 sm:p-5" style={card}>
          <div className="mb-3 flex items-center gap-3">
            <ToolMark tool={tool} size={40} />
            <div className="min-w-0 flex-1">
              <h3 className="m-0 text-sm font-semibold text-fd-foreground">Ask your agent</h3>
              <p className="m-0 text-xs leading-5 text-fd-muted-foreground">
                Paste into {tool.name}. The prompt has it check the item and wait for your yes.
              </p>
            </div>
            <CopyButton key={recipe.prompt} text={recipe.prompt} label="Copy prompt" />
          </div>
          <pre className={code} style={well}>{recipe.prompt}</pre>
        </div>
      )}

      <div className="rounded-[14px] p-4 sm:p-5" style={card}>
        <div role="group" aria-label="Choose your tool" className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))]">
          {TOOLS.map((t) => {
            const on = t.id === tool.id;
            const method = recipeOf(t).method;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => onTool(t.id)}
                className="flex min-h-13 cursor-pointer items-center gap-2 rounded-[10px] border-0 px-2 text-left outline-none transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-fd-primary"
                style={{ background: on ? 'var(--accent-light)' : 'var(--bg-elevated)', boxShadow: on ? 'inset 0 0 0 1.5px var(--accent)' : undefined }}
              >
                <span style={method === 'Not supported' ? { opacity: 0.4 } : undefined}>
                  <ToolMark tool={t} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium leading-[18px] text-fd-foreground">{t.name}</span>
                  <span className="block truncate text-xs leading-4 text-fd-muted-foreground">{method}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="mb-4 mt-6 flex flex-wrap items-center gap-3">
          <ToolMark tool={tool} size={40} />
          <div className="min-w-0 flex-1">
            <h3 className="m-0 text-sm font-semibold text-fd-foreground">{tool.name}</h3>
            <p className="m-0 text-xs leading-5 text-fd-muted-foreground">
              {tool.maker}
              <span className="mx-1.5 opacity-50">·</span>
              <a href={tool.docs} target="_blank" rel="noreferrer">Its docs</a>
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-5">
          {recipe.blocks.map((b, i) => (
            <BlockView key={`${tool.id}-${i}`} block={b} />
          ))}
        </div>
      </div>

      <p className="m-0 text-xs text-fd-muted-foreground">Installs from the author&apos;s source, not from harness-kit. Read what you install.</p>
    </div>
  );
}
