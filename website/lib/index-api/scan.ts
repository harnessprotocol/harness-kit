// Groups a scan's findings so the same message is listed once with its places.
// No relative imports: scripts/index-api.test.mjs loads this file directly with Node.
import type { ScanFinding } from './client';

export interface FindingGroup {
  severity: 'critical' | 'warning';
  message: string;
  recommendation?: string;
  places: ScanFinding[];
}

/** Critical first, then the messages found in the most places. Informational notes are left out. */
export function groupFindings(findings: ScanFinding[]): FindingGroup[] {
  const groups = new Map<string, FindingGroup>();
  for (const f of findings) {
    if (f.severity !== 'critical' && f.severity !== 'warning') continue;
    const key = `${f.severity}\n${f.message}`;
    const group = groups.get(key) ?? { severity: f.severity, message: f.message, recommendation: f.recommendation, places: [] };
    group.places.push(f);
    groups.set(key, group);
  }
  const rank = (g: FindingGroup) => (g.severity === 'critical' ? 0 : 1);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.places.length - a.places.length);
}
