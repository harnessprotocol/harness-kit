import { SKILL_FOLDERS } from '@/lib/index-api/kit';

const AGENTS = SKILL_FOLDERS.flatMap(({ tools }) => tools.map(([id, label]) => ({ id, label })));

/**
 * A static row of supported AI coding agent badges — signals cross-platform
 * compatibility to engineers evaluating the marketplace.
 */
export function SupportedAgents() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <span className="mr-1 text-xs text-fd-muted-foreground">Works with</span>
      {AGENTS.map((agent) => (
        <span
          key={agent.id}
          className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium text-fd-muted-foreground transition-colors"
          style={{
            background: 'var(--bg-surface)',
          }}
        >
          {agent.label}
        </span>
      ))}
    </div>
  );
}
