import matrix from '@/lib/capability-matrix.generated.json';

const DOMAINS = ['instructions', 'skill', 'mcp-server', 'permissions', 'plugin'] as const;
const LABEL: Record<string, string> = {
  native: 'Native',
  translated: 'Translated',
  'source-only': 'harness.yaml only',
  unsupported: 'No',
  'not-applicable': 'n/a',
};

type Cell = { resource: string; operations?: { apply?: string } };
type Row = { id: string; label: string; cells: Cell[] };

const levelOf = (row: Row, domain: string) => row.cells.find((c) => c.resource === domain)?.operations?.apply ?? 'unsupported';
/** Known levels get a label; an unknown one prints as-is rather than as "undefined". */
export const labelOf = (level: string) => LABEL[level] ?? level;
const classOf = (level: string) => `lv-${LABEL[level] ? level : 'unknown'}`;
const resourceLabel = (id: string) => matrix.resources.find((r: { id: string; label: string }) => r.id === id)?.label ?? id;

export function ToolSupport() {
  const rows = matrix.rows as unknown as Row[];
  return (
    <section className="home-sec">
      <h2>What each tool can actually take</h2>
      <p>
        Generated from harness-kit&apos;s own code, so it cannot claim more than is built. Native means harness-kit writes the
        tool&apos;s own format. Translated means it converts to it. harness.yaml only means it stays in harness.yaml and is not written to the tool.
      </p>
      <div className="home-mx" role="table" aria-label="Write support by tool">
        <div className="home-mx-r home-mx-h" role="row">
          <span role="columnheader">Tool</span>
          {DOMAINS.map((d) => (
            <span key={d} role="columnheader">{resourceLabel(d)}</span>
          ))}
        </div>
        {rows.map((r) => (
          <div className="home-mx-r" role="row" key={r.id}>
            <span role="rowheader">{r.label}</span>
            {DOMAINS.map((d) => {
              const l = levelOf(r, d);
              return (
                <span key={d} role="cell" className={classOf(l)}>{labelOf(l)}</span>
              );
            })}
          </div>
        ))}
      </div>
      <p className="home-legend">Generated {new Date(matrix.generatedAt).toISOString().slice(0, 10)}. No means harness-kit does not write that file type for that tool.</p>
    </section>
  );
}
