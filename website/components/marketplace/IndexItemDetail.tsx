'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Fragment, useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import { API_URL, KIND_LABEL, getItem, getVersions, installPlan, listedBy, repoUrl, topicColor, topicLabel } from '@/lib/index-api/client';
import { inside } from '@/lib/index-api/contents';
import type { IndexDetail, IndexVersion } from '@/lib/index-api/client';
import { avatarUrl, coverImageUrl, initials } from '@/lib/index-api/cover';
import { capabilitiesFrom } from '@/lib/index-api/install';
import type { InstallPlan } from '@/lib/index-api/install';
import { Avatar } from './Avatar';
import { formatStars, itemHue, sharesRepoStars } from './IndexBrowser';
import { ItemCover } from './ItemCover';
import { ScanReport } from './ScanReport';
import { SelectButton } from './tray';

// One item from the index. All of it is third-party text: rendered as text (the README
// excerpt as markdown with HTML and images dropped), linked only to GitHub and the index API.

type Load<T> = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready'; value: T };

const panel = 'rounded-2xl p-5';
const panelStyle = { background: 'var(--bg-surface)' };
const chip = 'rounded-lg px-2.5 py-1 text-[13px] text-fd-foreground';
const chipStyle = { background: 'var(--bg-elevated)' };
/** The excerpt is cut mid-document: keep only its leading prose paragraphs, before any list, heading or table. */
function leadParagraphs(excerpt: string): string {
  const out: string[] = [];
  for (const block of excerpt.split(/\n\s*\n/)) {
    const b = block.trim();
    if (!b) continue;
    const prose = !/^(#|[-*+] |\d+\. |\||>|```|<|!\[)/.test(b);
    if (prose) out.push(b);
    else if (out.length > 0) break;
    if (out.length === 3) break;
  }
  return out.join('\n\n');
}

const date = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

export function IndexItemDetail() {
  const id = useSearchParams().get('id') ?? '';
  const [detail, setDetail] = useState<Load<IndexDetail>>({ status: 'loading' });
  const [versions, setVersions] = useState<IndexVersion[]>([]);
  const [plan, setPlan] = useState<Load<InstallPlan | null>>({ status: 'loading' });

  useEffect(() => {
    if (!id) {
      setDetail({ status: 'missing' });
      return;
    }
    const controller = new AbortController();
    setDetail({ status: 'loading' });
    setPlan({ status: 'loading' });
    getItem(id, controller.signal)
      .then((d) => {
        setDetail({ status: 'ready', value: d });
        document.title = `${d.item.name} | Marketplace | Harness Kit`;
        if (d.blocked) {
          setPlan({ status: 'ready', value: null });
          return;
        }
        installPlan(d, controller.signal)
          .then((p) => setPlan({ status: 'ready', value: p }))
          .catch(() => !controller.signal.aborted && setPlan({ status: 'ready', value: null }));
      })
      .catch((e: Error) => {
        if (controller.signal.aborted) return;
        setDetail({ status: e.message === '404' || e.message === '400' ? 'missing' : 'error' });
      });
    getVersions(id, controller.signal)
      .then((v) => setVersions(v.versions))
      .catch(() => {});
    return () => controller.abort();
  }, [id]);

  if (detail.status === 'loading') {
    // Placeholders in the page's own layout, so nothing jumps when the item arrives.
    const bar = 'animate-pulse rounded-lg';
    const fill = { background: 'var(--bg-surface)' };
    return (
      <div aria-busy="true" aria-label="Loading">
        <div className={`${bar} mb-7 h-5 w-48`} style={fill} />
        <div className="flex flex-wrap items-start gap-10">
          <div className="min-w-0 flex-[999_1_560px]">
            <div className={`${bar} mb-7 aspect-[12/5] w-full`} style={fill} />
            <div className={`${bar} mb-4 h-6 w-20`} style={fill} />
            <div className={`${bar} mb-4 h-10 w-2/3`} style={fill} />
            <div className={`${bar} mb-2 h-6 w-full`} style={fill} />
            <div className={`${bar} mb-10 h-6 w-4/5`} style={fill} />
            <div className={`${bar} h-40 w-full`} style={fill} />
          </div>
          <div className="flex min-w-0 max-w-[400px] flex-[1_1_320px] flex-col gap-4">
            <div className={`${bar} h-11 w-full`} style={fill} />
            <div className={`${bar} h-44 w-full rounded-2xl`} style={fill} />
            <div className={`${bar} h-64 w-full rounded-2xl`} style={fill} />
          </div>
        </div>
      </div>
    );
  }
  if (detail.status !== 'ready') {
    return (
      <div className="rounded-2xl px-6 py-16 text-center" style={panelStyle}>
        <p className="mb-4 text-fd-muted-foreground">
          {detail.status === 'missing' ? 'This item is not in the index.' : 'The index is not responding.'}
        </p>
        <Link href="/marketplace" className="text-fd-foreground">Back to the marketplace</Link>
      </div>
    );
  }

  const { item, current, blocked, signed, latest, scan } = detail.value;
  // Hooks and mods are code that runs on its own, whatever the scan's patterns matched.
  const runsCode = inside(detail.value.facts?.contents)?.found.some((f) => f.type === 'mods' || f.type === 'hooks') ?? false;
  const gh = repoUrl(item.repo);
  const stars = formatStars(item.stars);
  const caps = capabilitiesFrom(scan?.findings.map((f) => f.category) ?? []);
  const marketplaces = listedBy(item);
  const owner = item.repo?.split('/')[0];
  const lead = item.excerpt ? leadParagraphs(item.excerpt) : '';
  const picture = blocked ? null : coverImageUrl(item.image);
  // A copy is shown only with its credit: the license asks for it.
  const credit = picture && item.imageCredit && coverImageUrl(item.imageCredit.licenseUrl) ? item.imageCredit : null;
  const removal = `https://github.com/harnessprotocol/harness-kit/issues/new?title=${encodeURIComponent(`Remove a picture: ${item.id}`)}`;
  const apiItem = `${API_URL}/api/v1/items/${encodeURIComponent(item.id)}`;

  return (
    <div>
      <nav aria-label="Breadcrumb" className="mb-7 text-[15px] text-fd-muted-foreground">
        <Link href="/marketplace" className="text-fd-muted-foreground no-underline hover:text-fd-foreground">← Marketplace</Link>
        <span className="mx-2 opacity-50">›</span>
        <Link href={`/marketplace?kind=${item.kind}`} className="text-fd-muted-foreground no-underline hover:text-fd-foreground">
          {KIND_LABEL[item.kind] ?? item.kind}
        </Link>
      </nav>

      {blocked && (
        <div className="mb-8 rounded-2xl px-5 py-4 text-[15px]" style={{ background: 'var(--danger-light)', color: 'var(--danger-text)' }}>
          This version is on the harness-kit blocklist. Do not install it.
        </div>
      )}

      <div className="flex flex-wrap items-start gap-10">
        <div className="min-w-0 flex-[999_1_560px]">
          <ItemCover seed={item.id} hue={itemHue(item)} image={credit ? picture : null} className={`${credit ? 'mb-2' : 'mb-7'} aspect-[12/5] rounded-2xl`}>
            <Avatar src={avatarUrl(item.repo)} label={initials(item.name)} className="size-24 text-3xl shadow-[var(--shadow-md)]" />
          </ItemCover>
          {credit && (
            <p className="mb-6 text-[13px] text-fd-muted-foreground">
              Image from {credit.repo}, resized.{' '}
              <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license} license</a>
              <span className="mx-2 opacity-40">·</span>
              <a href={removal} target="_blank" rel="noreferrer">Request removal</a>
            </p>
          )}
          <span className="mb-3.5 inline-block rounded-lg px-2.5 py-1 text-[13px]" style={{ background: 'var(--accent-light)', color: 'var(--accent-text)' }}>
            {KIND_LABEL[item.kind] ?? item.kind}
          </span>
          <h1 className="font-display mb-3 break-words text-4xl font-bold tracking-tight text-fd-foreground">{item.name}</h1>
          <p className={`${item.tags?.length ? 'mb-5' : 'mb-10'} break-words text-xl leading-relaxed text-fd-muted-foreground`}>
            {item.description || 'No description.'}
          </p>
          {item.tags && item.tags.length > 0 && (
            <div className="mb-10 flex flex-wrap gap-2">
              {item.tags.filter((t) => /^[a-z][a-z-]{0,30}$/.test(t)).map((t) => (
                <Link
                  key={t}
                  href={`/marketplace?tag=${t}`}
                  className="rounded-full px-3.5 py-1 text-sm no-underline hover:brightness-110"
                  style={{ color: topicColor(t), background: `color-mix(in oklch, ${topicColor(t)} 12%, transparent)` }}
                >
                  {topicLabel(t)}
                </Link>
              ))}
            </div>
          )}

          {lead && (
            <section aria-labelledby="readme-h" className="mb-11">
              <h2 id="readme-h" className="mb-3 text-xl font-bold text-fd-foreground">From the README</h2>
              <div className="max-w-none break-words [&_p]:mb-3 [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 text-[16px] leading-relaxed text-fd-muted-foreground [&_a]:text-fd-foreground [&_h1]:text-xl [&_h2]:text-lg">
                <Markdown skipHtml disallowedElements={['img']} unwrapDisallowed>
                  {lead}
                </Markdown>
              </div>
              {gh && (
                <a href={`${gh}#readme`} target="_blank" rel="noreferrer nofollow" className="mt-3 inline-block text-[15px]">
                  Read the full README on GitHub
                </a>
              )}
              {owner && item.license && (
                <p className="mt-2 text-[13px] text-fd-muted-foreground">
                  Excerpt from {item.repo}, {item.license} license.
                </p>
              )}
            </section>
          )}

          <section aria-labelledby="install-h" className="mb-11">
            <h2 id="install-h" className="mb-3 text-xl font-bold text-fd-foreground">Install</h2>
            <InstallBody plan={plan} blocked={blocked} gh={gh} />
          </section>

          {scan !== null && <ScanReport id={item.id} repo={item.repo} commit={current?.commit} scan={scan} />}

          {versions.length > 0 && (
            <section aria-labelledby="ver-h">
              <h2 id="ver-h" className="mb-3 text-xl font-bold text-fd-foreground">Versions</h2>
              <div className="overflow-x-auto rounded-2xl" style={panelStyle}>
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-fd-muted-foreground">
                      <th className="px-5 py-3 font-medium">Commit</th>
                      <th className="px-5 py-3 font-medium">Digest</th>
                      <th className="px-5 py-3 font-medium">Indexed</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-[13px] text-fd-foreground">
                    {versions.slice(0, 10).map((v) => (
                      <tr key={v.digest} style={v.current ? { background: 'var(--bg-elevated)' } : undefined}>
                        <td className="px-5 py-3">{v.commit?.slice(0, 7) ?? '—'}</td>
                        <td className="px-5 py-3">{v.digest.slice(0, 12)}…</td>
                        <td className="px-5 py-3">{date(v.indexedAt)}</td>
                        <td className="px-5 py-3 font-sans" style={{ color: v.blocked ? 'var(--danger-text)' : v.current ? 'var(--success-text)' : undefined }}>
                          {v.blocked ? 'Blocked' : v.current ? (signed ? 'Current · signed' : 'Current') : 'Earlier'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>

        <aside className="flex min-w-0 max-w-[400px] flex-[1_1_320px] flex-col gap-4">
          <div className="flex gap-2.5">
            {stars && (
              <span className="inline-flex h-11 items-center gap-2 rounded-xl px-4 font-medium text-fd-foreground" style={panelStyle}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--warning-text)" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                  <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z" />
                </svg>
                {stars}
                {sharesRepoStars(item.id) && <span className="font-normal text-fd-muted-foreground">repo</span>}
              </span>
            )}
            {gh && (
              <a href={gh} target="_blank" rel="noreferrer nofollow" className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl font-medium text-fd-foreground no-underline hover:brightness-110" style={panelStyle}>
                GitHub ↗
              </a>
            )}
          </div>

          <SelectButton item={item} className="h-11 rounded-xl bg-[var(--bg-surface)] font-medium text-fd-foreground hover:brightness-110" />

          {plan.status === 'ready' && plan.value && !blocked && <QuickInstall plan={plan.value} />}

          <section aria-labelledby="touch-h" className={panel} style={panelStyle}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 id="touch-h" className="text-[15px] font-semibold text-fd-foreground">What it can touch</h2>
              {signed ? (
                <span className="rounded-full px-2.5 py-1 text-xs" style={{ background: 'var(--success-light)', color: 'var(--success-text)' }}>✓ Signed</span>
              ) : (
                <span className="rounded-full px-2.5 py-1 text-xs text-fd-muted-foreground" style={chipStyle}>Not signed yet</span>
              )}
            </div>
            {scan === null ? (
              <p className="text-sm text-fd-muted-foreground">
                {item.kind === 'mcp-server' ? 'MCP Registry entries are not scanned: the index holds no code for them.' : 'Not scanned yet.'}
              </p>
            ) : caps.length > 0 ? (
              <div className="mb-3 flex flex-wrap gap-2">
                {caps.map((c) => (
                  <span key={c} className={chip} style={chipStyle}>{c}</span>
                ))}
              </div>
            ) : (
              <p className="mb-3 text-sm text-fd-muted-foreground">
                {runsCode ? '' : 'Instructions and text only. '}The scan found no file, shell or network access.
              </p>
            )}
            {current && scan !== null && (
              <p className="mb-1.5 text-[13px] text-fd-muted-foreground">
                Scanned at <span className="font-mono text-fd-foreground">{current.commit?.slice(0, 7) ?? current.digest.slice(0, 7)}</span>
                {latest?.record.signedAt ? ` (${date(latest.record.signedAt)})` : ''}. {blocked ? 'On the blocklist.' : 'Not on the blocklist.'}
              </p>
            )}
            <p className="text-[13px]">
              {latest && (
                <>
                  <a href={apiItem} target="_blank" rel="noreferrer">Signed record</a>
                  <span className="mx-2 opacity-40">·</span>
                </>
              )}
              <a href={`${API_URL}/api/v1/blocklist`} target="_blank" rel="noreferrer">Blocklist</a>
            </p>
          </section>

          {item.kind === 'plugin' && <WhatsInside contents={detail.value.facts?.contents} />}

          <section aria-labelledby="det-h" className={panel} style={panelStyle}>
            <h2 id="det-h" className="mb-3 text-[15px] font-semibold text-fd-foreground">Details</h2>
            <dl className="grid grid-cols-2 gap-y-2.5 text-sm">
              {owner && (
                <>
                  <dt className="text-fd-muted-foreground">Author</dt>
                  <dd className="flex min-w-0 items-center justify-end gap-2 text-fd-foreground">
                    <Avatar src={avatarUrl(item.repo)} label={initials(owner)} className="size-5 text-[9px]" />
                    <span className="truncate">@{owner}</span>
                  </dd>
                </>
              )}
              {typeof item.stars === 'number' && (
                <>
                  <dt className="text-fd-muted-foreground">{sharesRepoStars(item.id) ? 'Repo stars' : 'GitHub stars'}</dt>
                  <dd className="text-right text-fd-foreground">{item.stars.toLocaleString()}</dd>
                </>
              )}
              <dt className="text-fd-muted-foreground">Kind</dt>
              <dd className="text-right text-fd-foreground">{KIND_LABEL[item.kind] ?? item.kind}</dd>
              <dt className="text-fd-muted-foreground">License</dt>
              <dd className="truncate text-right text-fd-foreground">{item.license ?? 'None found'}</dd>
              {current && (
                <>
                  <dt className="text-fd-muted-foreground">Files</dt>
                  <dd className="text-right text-fd-foreground">{current.files.toLocaleString()}</dd>
                </>
              )}
              <dt className="text-fd-muted-foreground">First seen</dt>
              <dd className="text-right text-fd-foreground">{date(item.firstSeen)}</dd>
              <dt className="text-fd-muted-foreground">Source</dt>
              <dd className="text-right text-fd-foreground">{item.id.startsWith('mcp:') ? 'MCP Registry' : 'GitHub'}</dd>
            </dl>
            {marketplaces.length > 0 && (
              <>
                <h3 className="mb-2.5 mt-5 text-sm font-semibold text-fd-muted-foreground">Listed in</h3>
                <div className="flex flex-wrap gap-2 font-mono text-xs">
                  {marketplaces.slice(0, 12).map((m) => (
                    <a key={m} href={`https://github.com/${m}`} target="_blank" rel="noreferrer nofollow" className={`${chip} no-underline`} style={chipStyle}>
                      {m}
                    </a>
                  ))}
                </div>
              </>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="h-9 cursor-pointer rounded-[10px] px-3.5 text-sm text-fd-foreground outline-none focus-visible:ring-2 focus-visible:ring-fd-primary/50"
      style={{ background: 'var(--bg-elevated)' }}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function QuickInstall({ plan }: { plan: InstallPlan }) {
  return (
    <section aria-labelledby="qi-h" className="overflow-hidden rounded-2xl" style={panelStyle}>
      <div className="flex items-center justify-between gap-2 py-3 pl-5 pr-3">
        <h2 id="qi-h" className="flex items-center gap-2 text-[15px] font-semibold text-fd-foreground">
          <span className="font-mono" style={{ color: 'var(--accent-text)' }}>&gt;_</span>
          Install <span className="text-xs font-normal text-fd-muted-foreground">· {plan.where}</span>
        </h2>
        <CopyButton text={plan.lines.join('\n')} />
      </div>
      <pre className="m-0 whitespace-pre-wrap break-all px-5 py-3.5 font-mono text-[13px] leading-6 text-fd-foreground" style={{ background: 'var(--bg-base)' }}>
        {plan.lines.map((l) => (
          <div key={l}>
            <span className="text-fd-muted-foreground">$ </span>
            {l}
          </div>
        ))}
      </pre>
    </section>
  );
}

function InstallBody({ plan, blocked, gh }: { plan: Load<InstallPlan | null>; blocked: boolean; gh: string | null }) {
  if (blocked) return <p className="text-[15px] text-fd-muted-foreground">No install command: this version is blocked.</p>;
  if (plan.status === 'loading') return <p className="text-[15px] text-fd-muted-foreground">Working out the install command…</p>;
  if (plan.status !== 'ready' || !plan.value) {
    return (
      <p className="text-[15px] text-fd-muted-foreground">
        No install command for this item yet: it is not in a marketplace or registry entry we can read safely.
        {gh && (
          <>
            {' '}See <a href={gh} target="_blank" rel="noreferrer nofollow">its repository</a> for instructions.
          </>
        )}
      </p>
    );
  }
  const text = plan.value.lines.join('\n');
  return (
    <>
      <p className="mb-2.5 text-[15px] text-fd-muted-foreground">In a {plan.value.where === 'Claude Code' ? 'terminal, with Claude Code installed' : 'terminal'}:</p>
      <div className="relative">
        <pre className="m-0 overflow-x-auto rounded-xl px-5 py-4 pr-24 font-mono text-sm leading-7 text-fd-foreground" style={panelStyle}>
          {text}
        </pre>
        <div className="absolute right-2.5 top-2.5">
          <CopyButton text={text} />
        </div>
      </div>
      {plan.value.note && <p className="mt-2.5 text-sm text-fd-muted-foreground">{plan.value.note}</p>}
      <p className="mt-2.5 text-sm text-fd-muted-foreground">
        Installs from the author&apos;s source, not from harness-kit. Read what you install.
      </p>
    </>
  );
}

function WhatsInside({ contents }: { contents: unknown }) {
  const held = inside(contents);
  return (
    <section aria-labelledby="inside-h" className={panel} style={panelStyle}>
      <h2 id="inside-h" className="mb-3 text-[15px] font-semibold text-fd-foreground">What&rsquo;s inside</h2>
      {held === null ? (
        <p className="text-sm text-fd-muted-foreground">Not checked yet.</p>
      ) : (
        <>
          {held.found.length > 0 ? (
            <dl className="grid grid-cols-2 gap-y-2.5 text-sm">
              {held.found.map((f) => (
                <Fragment key={f.type}>
                  <dt className="text-fd-muted-foreground">{f.label}</dt>
                  <dd className="text-right text-fd-foreground">{f.count.toLocaleString()}</dd>
                </Fragment>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-fd-muted-foreground">No skills, commands, agents, hooks, mods or MCP servers found in the plugin&rsquo;s files.</p>
          )}
          {held.unread.length > 0 && <p className="mt-3 text-[13px] text-fd-muted-foreground">Could not be read: {held.unread.join(', ')}.</p>}
          {held.mod && <p className="mt-3 text-[13px] text-fd-muted-foreground">A mod runs its own code inside Claude Code, and works only there.</p>}
        </>
      )}
    </section>
  );
}
