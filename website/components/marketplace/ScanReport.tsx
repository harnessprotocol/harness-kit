import Link from 'next/link';
import { isCommit, pathFromId } from '@/lib/index-api/install';
import { groupFindings, type FindingGroup } from '@/lib/index-api/scan';
import type { ScanFinding, ScanView } from '@/lib/index-api/client';

// The index's security scan of one version. Messages and paths are third-party text: rendered
// as text, and a path becomes a link only to GitHub at the scanned commit.

/** Places listed under one finding before the rest fold away. */
const PLACES_SHOWN = 5;
/** The scanner's lead-in, which repeats on every row and says less than what follows it. */
const PREFIX = /^(Suspicious|Broad filesystem access) pattern detected: /;

const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]';
const summaryRow = `flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-5 py-3 [&::-webkit-details-marker]:hidden ${focusRing}`;

function headline(s: ScanView): { color: string; text: string } {
  if (s.status === 'not-scanned') return { color: 'var(--fd-muted-foreground)', text: 'Not scanned' };
  if (s.criticalCount > 0) {
    const also = s.warningCount > 0 ? ` and ${count(s.warningCount, 'warning')}` : '';
    return { color: 'var(--danger-text)', text: `${count(s.criticalCount, 'critical finding')}${also}` };
  }
  if (s.warningCount > 0) return { color: 'var(--warning-text)', text: count(s.warningCount, 'warning') };
  return { color: 'var(--success-text)', text: 'No known risky patterns' };
}

function Chevron() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 shrink-0 text-fd-muted-foreground transition-transform in-[details[open]>summary]:rotate-90 motion-reduce:transition-none">
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function fileUrl(id: string, repo: string | undefined, commit: string | undefined, f: ScanFinding): string | null {
  if (!repo || !commit || !isCommit(commit) || !f.file_path) return null;
  const base = pathFromId(id, repo);
  const parts = f.file_path.split('/');
  if (base === null || parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  const path = [...(base ? base.split('/') : []), ...parts].map(encodeURIComponent).join('/');
  const line = typeof f.line_number === 'number' && f.line_number > 0 ? `#L${f.line_number}` : '';
  return `https://github.com/${repo}/blob/${commit}/${path}${line}`;
}

type Target = { id: string; repo?: string; commit?: string };

function Place({ target, finding }: { target: Target; finding: ScanFinding }) {
  if (!finding.file_path) return null;
  const url = fileUrl(target.id, target.repo, target.commit, finding);
  const where = `${finding.file_path}${finding.line_number ? `:${finding.line_number}` : ''}`;
  return (
    <li className="truncate font-mono text-[13px] leading-7 text-fd-muted-foreground" title={where}>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer nofollow" className="text-fd-muted-foreground hover:text-fd-foreground">
          {where}
        </a>
      ) : (
        where
      )}
    </li>
  );
}

function Finding({ target, group, open }: { target: Target; group: FindingGroup; open?: boolean }) {
  const first = group.places.slice(0, PLACES_SHOWN);
  const rest = group.places.slice(PLACES_SHOWN);
  const list = 'm-0 list-none p-0';
  return (
    <details open={open} className="rounded-xl" style={{ background: 'var(--bg-surface)' }}>
      <summary className={summaryRow}>
        <Chevron />
        <span className="min-w-0 flex-1 break-words text-[15px] text-fd-foreground">{group.message.replace(PREFIX, '')}</span>
        <span className="shrink-0 text-[13px] text-fd-muted-foreground">{count(group.places.length, 'place')}</span>
      </summary>
      <div className="pb-4 pl-12 pr-5">
        {group.recommendation && <p className="mb-2 text-[14px] text-fd-muted-foreground">{group.recommendation}</p>}
        <ul className={list}>
          {first.map((f, i) => (
            <Place key={i} target={target} finding={f} />
          ))}
        </ul>
        {rest.length > 0 && (
          <details className="group/more">
            <summary className={`w-fit cursor-pointer list-none py-1.5 text-[13px] font-medium text-fd-foreground group-open/more:hidden [&::-webkit-details-marker]:hidden ${focusRing}`}>
              Show {count(rest.length, 'more place')}
            </summary>
            <ul className={list}>
              {rest.map((f, i) => (
                <Place key={i} target={target} finding={f} />
              ))}
            </ul>
          </details>
        )}
      </div>
    </details>
  );
}

export function ScanReport({ id, repo, commit, scan }: { id: string; repo?: string; commit?: string; scan: ScanView }) {
  const groups = groupFindings(scan.findings);
  const critical = groups.filter((g) => g.severity === 'critical');
  const warnings = groups.filter((g) => g.severity === 'warning');
  const { color, text } = headline(scan);
  const target = { id, repo, commit };

  return (
    <section aria-labelledby="scan-h" className="mb-11">
      <h2 id="scan-h" className="mb-3 text-xl font-bold text-fd-foreground">Security scan</h2>
      <p className="mb-1 text-[16px]">
        <span className="font-medium" style={{ color }}>{text}</span>
        {scan.status !== 'not-scanned' && (
          <span className="text-fd-muted-foreground"> · {scan.scannedFiles.toLocaleString()} of {scan.totalFiles.toLocaleString()} files scanned</span>
        )}
      </p>
      <p className="mb-4 text-[15px] text-fd-muted-foreground">
        Warnings are often normal, such as running a script or reading a token. Automated checks find known patterns. They do not
        certify an item.{' '}
        <Link href="/marketplace/security" className="text-fd-foreground underline-offset-4 hover:underline">
          How flags and blocks work
        </Link>
      </p>

      {/* Critical findings mean harm on their own, so their list is never folded away. */}
      {critical.length > 0 && (
        <div className="mb-3 flex flex-col gap-1.5">
          {critical.map((g) => (
            <Finding key={g.message} target={target} group={g} open />
          ))}
        </div>
      )}
      {warnings.length > 0 && (
        <details>
          <summary className={`${summaryRow} w-fit`} style={{ background: 'var(--bg-surface)' }}>
            <Chevron />
            <span className="text-[15px] font-medium text-fd-foreground">
              View warnings <span className="font-normal text-fd-muted-foreground">· {count(warnings.length, 'type')}</span>
            </span>
          </summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {warnings.map((g) => (
              <Finding key={g.message} target={target} group={g} />
            ))}
          </div>
        </details>
      )}
      {scan.findingsTruncated && (
        <p className="mt-3 text-[13px] text-fd-muted-foreground">This scan found more than can be listed here.</p>
      )}
    </section>
  );
}
