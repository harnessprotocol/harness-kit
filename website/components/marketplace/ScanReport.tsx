import { isCommit, pathFromId } from '@/lib/index-api/install';
import type { ScanFinding, ScanStatus, ScanView } from '@/lib/index-api/client';

// The index's security scan of one version. Messages and paths are third-party text: rendered
// as text, and a path becomes a link only to GitHub at the scanned commit.

const SUMMARY: Record<ScanStatus, { color: string; text: (s: ScanView) => string }> = {
  critical: {
    color: 'var(--danger-text)',
    text: (s) => `${s.criticalCount} critical ${s.criticalCount === 1 ? 'finding' : 'findings'}`,
  },
  warnings: { color: 'var(--warning-text)', text: (s) => `${s.warningCount} ${s.warningCount === 1 ? 'warning' : 'warnings'}` },
  'no-findings': { color: 'var(--success-text)', text: () => 'No known risky patterns' },
  'not-scanned': { color: 'var(--fd-muted-foreground)', text: () => 'Not scanned' },
};

const RANK: Record<string, number> = { critical: 0, warning: 1 };

function fileUrl(id: string, repo: string | undefined, commit: string | undefined, f: ScanFinding): string | null {
  if (!repo || !commit || !isCommit(commit) || !f.file_path) return null;
  const base = pathFromId(id, repo);
  const parts = f.file_path.split('/');
  if (base === null || parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  const path = [...(base ? base.split('/') : []), ...parts].map(encodeURIComponent).join('/');
  const line = typeof f.line_number === 'number' && f.line_number > 0 ? `#L${f.line_number}` : '';
  return `https://github.com/${repo}/blob/${commit}/${path}${line}`;
}

export function ScanReport({ id, repo, commit, scan }: { id: string; repo?: string; commit?: string; scan: ScanView }) {
  const shown = scan.findings
    .filter((f) => f.severity in RANK)
    .sort((a, b) => RANK[a.severity]! - RANK[b.severity]!);
  const summary = SUMMARY[scan.status];

  return (
    <section aria-labelledby="scan-h" className="mb-11">
      <h2 id="scan-h" className="mb-3 text-xl font-bold text-fd-foreground">Security scan</h2>
      <p className="mb-1 text-[16px]">
        <span className="font-medium" style={{ color: summary.color }}>{summary.text(scan)}</span>
        {scan.status !== 'not-scanned' && (
          <span className="text-fd-muted-foreground"> · {scan.scannedFiles.toLocaleString()} of {scan.totalFiles.toLocaleString()} files scanned</span>
        )}
      </p>
      <p className="mb-4 text-[15px] text-fd-muted-foreground">
        Every file is checked for known risky patterns. A scan cannot prove an item is safe.
      </p>
      {shown.length > 0 && (
        <ul className="flex list-none flex-col gap-1.5 p-0">
          {shown.map((f, i) => {
            const url = fileUrl(id, repo, commit, f);
            const where = f.file_path ? `${f.file_path}${f.line_number ? `:${f.line_number}` : ''}` : null;
            const critical = f.severity === 'critical';
            return (
              <li
                key={i}
                className="grid grid-cols-[5.5rem_1fr] gap-x-4 gap-y-1 rounded-xl px-5 py-3.5 text-[15px]"
                style={{ background: 'var(--bg-surface)' }}
              >
                <span className="pt-px text-[13px] font-medium" style={{ color: critical ? 'var(--danger-text)' : 'var(--warning-text)' }}>
                  {critical ? 'Critical' : 'Warning'}
                </span>
                <span className="min-w-0 break-words text-fd-foreground">{f.message}</span>
                {where && (
                  <span className="col-start-2 min-w-0 truncate font-mono text-[13px]">
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer nofollow" className="text-fd-muted-foreground hover:text-fd-foreground">
                        {where}
                      </a>
                    ) : (
                      <span className="text-fd-muted-foreground">{where}</span>
                    )}
                  </span>
                )}
                {critical && f.recommendation && <span className="col-start-2 text-[14px] text-fd-muted-foreground">{f.recommendation}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {scan.findingsTruncated && <p className="mt-3 text-[13px] text-fd-muted-foreground">Showing the first 100 findings.</p>}
    </section>
  );
}
