import Link from 'next/link';
import matrix from '@/lib/capability-matrix.generated.json';

const SHOWN = ['claude-code', 'codex', 'copilot-vscode', 'grok-build', 'opencode', 'zed', 'cline', 'devin'];
const SHORT: Record<string, string> = { 'copilot-vscode': 'GitHub Copilot' };

/** Names come from the generated matrix, so a renamed or removed tool cannot linger here. */
export function ToolStrip() {
  const rows = matrix.rows as { id: string; label: string }[];
  const shown = SHOWN.flatMap((id) => rows.filter((r) => r.id === id));
  return (
    <ul className="home-tools" aria-label="Supported tools">
      {shown.map((r) => (
        <li key={r.id}>{SHORT[r.id] ?? r.label}</li>
      ))}
      <li>
        <Link href="/tools">+ {rows.length - shown.length} more</Link>
      </li>
    </ul>
  );
}
