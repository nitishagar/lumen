/**
 * Self-contained HTML report renderer (E2.3): ONE file a consultant can send
 * — inline CSS only, zero external requests, zero scripts, an attributions
 * footer, and provenance on every group. ALL text is HTML-escaped and every
 * href is attribute-encoded (page titles/snippets are hostile by default).
 */
import type { SiteAuditReport } from '@lumen-seo/core';
import { UA_VERSION } from '@lumen-seo/core';
import { builtInRuleMetadata, isAiBotWallDetails, isAiCrawlerMatrixDetails, isAiPolicySourcesDetails } from '@lumen-seo/audit';
import type { AiBotWallDetails, AiCrawlerMatrixRow } from '@lumen-seo/audit';

export const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Attribute-safe URL: escape after refusing non-http(s) schemes (javascript: etc.). */
export const safeHref = (raw: string): string => {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '#blocked';
    return escapeHtml(u.href);
  } catch {
    return '#invalid';
  }
};

export const renderHtml = (report: SiteAuditReport): string => {
  const c = report.summary.countsBySeverity;
  const groups = report.summary.byRule ?? [];
  const rows = groups
    .map(
      (g) => `
      <tr class="sev-${g.severity}">
        <td>${escapeHtml(g.severity)}</td>
        <td>${g.helpUrl === undefined ? escapeHtml(g.ruleId) : `<a href="${safeHref(g.helpUrl)}">${escapeHtml(g.ruleId)}</a>`}</td>
        <td class="num">${g.affectedPages}</td>
        <td>${escapeHtml(g.fixHint ?? 'no fix hint provided')}</td>
        <td class="urls">${g.sampleUrls.map((u) => `<a href="${safeHref(u)}">${escapeHtml(u)}</a>`).join('<br>')}</td>
      </tr>`,
    )
    .join('');
  const pages = report.pages
    .map(
      (p) =>
        `<tr><td><a href="${safeHref(p.url)}">${escapeHtml(p.url)}</a></td><td class="num">${p.status ?? '—'}</td><td class="num">${p.score ?? '—'}</td><td>${
          p.skipped === undefined ? escapeHtml(p.title ?? '') : `skipped (${escapeHtml(p.skipped.reason)})`
        }</td></tr>`,
    )
    .join('');
  // #59 AC5: site-rule findings with no crawled page row (zero-page runs).
  const siteIssues = report.siteIssues ?? [];
  const allIssues = [...report.pages.flatMap((p) => p.issues), ...siteIssues];
  const siteSection =
    siteIssues.length === 0
      ? ''
      : `<h2>Site-level findings</h2>\n<table><thead><tr><th>severity</th><th>rule</th><th>finding</th><th>fix</th></tr></thead><tbody>${siteIssues
          .map(
            (i) =>
              `<tr><td>${escapeHtml(i.severity)}</td><td>${escapeHtml(i.ruleId)}</td><td>${escapeHtml(i.message)}</td><td>${escapeHtml(i.fixHint ?? '')}</td></tr>`,
          )
          .join('')}</tbody></table>`;
  // #60 I8: agent groups with spec maturity (older reports without agents render as before).
  const agentsSection = (() => {
    if (report.agents === undefined) return '';
    const meta = builtInRuleMetadata();
    const rows = (['access', 'understanding', 'action', 'commerce'] as const)
      .map((group) => {
        const g = (report.agents as NonNullable<SiteAuditReport['agents']>).groups[group];
        const specs = meta
          .filter((m) => m.agentGroup === group)
          .flatMap((m) => m.specs ?? [])
          .map((s) => `${s.name} [${s.maturity}]`)
          .join(', ');
        return `<tr><td>${group}</td><td>${g.total === 0 ? '–' : `${g.passed}/${g.total}`}</td><td>${escapeHtml(specs === '' ? '–' : specs)}</td></tr>`;
      })
      .join('');
    // #60 to-do 4: section per group with its findings and the spec maturity label beside each.
    const metaById = new Map(meta.filter((m) => m.agentGroup !== undefined).map((m) => [m.id, m] as const));
    const maturityLabel = (ruleId: string): string => {
      const labels = [...new Set((metaById.get(ruleId)?.specs ?? []).map((s) => s.maturity))];
      return labels.length === 0 ? '[—]' : `[${labels.join(', ')}]`;
    };
    const groupSections = (['access', 'understanding', 'action', 'commerce'] as const)
      .map((group) => {
        const g = (report.agents as NonNullable<SiteAuditReport['agents']>).groups[group];
        const label = group.charAt(0).toUpperCase() + group.slice(1);
        const findings = allIssues.filter((i) => metaById.get(i.ruleId)?.agentGroup === group);
        const findingCount = findings.length;
        const body = findings.length === 0
          ? `<p>${g.total === 0 ? 'No agent rules ran in this group.' : 'No findings.'}</p>`
          : `<ul>${findings.map((i) => {
              const url = i.url !== undefined ? ` <span class="urls"><a href="${safeHref(i.url)}">${escapeHtml(i.url)}</a></span>` : '';
              return `<li><span class="sev-${i.severity}">${escapeHtml(i.severity)}</span> <code>${escapeHtml(i.ruleId)}</code> ${escapeHtml(maturityLabel(i.ruleId))} — ${escapeHtml(i.message)}${url}</li>`;
            }).join('')}</ul>`;
        return `<h3>${label}</h3><p>${g.total === 0 ? '–' : `${g.passed}/${g.total}`} passed · ${findingCount} finding${findingCount === 1 ? '' : 's'}</p>${body}`;
      })
      .join('\n');
    return `<h2>Agents</h2>\n<table><thead><tr><th>Group</th><th>Passed</th><th>Specs</th></tr></thead><tbody>${rows}</tbody></table>\n${groupSections}`;
  })();
  // #55 R4/R5: the full ai-crawler matrix plus vendor sources (older reports
  // without details render as before).
  const matrixDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiCrawlerMatrixDetails);
  const matrixObeys = (r: AiCrawlerMatrixRow): string => {
    const note = r.note !== undefined ? ` — ${escapeHtml(r.note)}` : '';
    const ip = r.ipListUrl !== undefined ? ` (<a href="${safeHref(r.ipListUrl)}">IP list</a>)` : '';
    return `${escapeHtml(r.obeysRobots)}${note}${ip}`;
  };
  const wafRows = matrixDetails?.matrix.filter((r) => r.wafNote !== undefined) ?? [];
  const matrixWaf = wafRows.length === 0
    ? ''
    : `<h3>User-triggered fetchers</h3><ul>${wafRows.map((r) => {
        const note = escapeHtml(r.wafNote ?? '');
        const linked = r.ipListUrl !== undefined
          ? note.replace(escapeHtml(r.ipListUrl), `<a href="${safeHref(r.ipListUrl)}">${escapeHtml(r.ipListUrl)}</a>`)
          : note;
        return `<li><code>${escapeHtml(r.token)}</code>: ${linked}</li>`;
      }).join('')}</ul>`;
  const matrixSection =
    matrixDetails === undefined
      ? ''
      : `<h2>AI-crawler matrix</h2>
<table><thead><tr><th>Token</th><th>Vendor</th><th>Purpose</th><th>Allowed</th><th>Matched group</th><th>Obeys robots.txt</th></tr></thead><tbody>${matrixDetails.matrix
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.token)}</td><td>${escapeHtml(r.vendor)}</td><td>${escapeHtml(r.purpose)}</td><td>${r.allowed ? 'allowed' : 'blocked'}</td><td>${escapeHtml(r.matchedGroup)}</td><td>${matrixObeys(r)}</td></tr>`,
        )
        .join('')}</tbody></table>${matrixWaf}`;
  const matrixSources =
    matrixDetails === undefined
      ? ''
      : ` AI-crawler sources (as of ${escapeHtml(matrixDetails.asOf)}): ${matrixDetails.sources
        .map((s) => `<a href="${safeHref(s.sourceUrl)}">${escapeHtml(s.vendor)}</a>`)
        .join(', ')}.`;
  // #56: the AI usage-sources table (older reports without details render as before).
  const policyDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiPolicySourcesDetails);
  const policySection =
    policyDetails === undefined
      ? ''
      : `<h2>AI usage signals</h2>\n<table><thead><tr><th>Source</th><th>Scope</th><th>Training</th><th>Search</th><th>Grounding</th><th>Maturity</th><th>Honored by</th></tr></thead><tbody>${policyDetails.sources
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.source)}</td><td>${escapeHtml(r.scope)}</td><td>${escapeHtml(r.train)}</td><td>${escapeHtml(r.search)}</td><td>${escapeHtml(r.grounding)}</td><td>${escapeHtml(r.maturity)}</td><td>${escapeHtml(r.honoredBy)}</td></tr>`,
        )
        .join('')}</tbody></table>`;
  // #58 F58: per-token x URL bot-wall status table from structured rows.
  const botWallDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiBotWallDetails) as AiBotWallDetails | undefined;
  const botWallSection =
    botWallDetails === undefined
      ? ''
      : `<h2>AI bot wall</h2>\n<table><thead><tr><th>Token</th><th>URL</th><th>HTTP</th><th>Size vs baseline</th><th>Challenge</th><th>402</th><th>Robots</th></tr></thead><tbody>${botWallDetails.tableRows
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.token)}</td><td>${escapeHtml(r.url)}</td><td>${escapeHtml(r.http)}</td><td>${escapeHtml(r.size)}</td><td>${escapeHtml(r.challenge)}</td><td>${escapeHtml(r.payment)}</td><td>${escapeHtml(r.robots)}</td></tr>`,
        )
        .join('')}</tbody></table>${botWallDetails.caveat !== undefined ? `<p>${escapeHtml(botWallDetails.caveat)}</p>` : ''}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>lumen audit — ${escapeHtml(String(report.configSnapshot.seed ?? ''))}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.55 system-ui, sans-serif; margin: 2rem auto; max-width: 60rem; padding: 0 1rem; }
  h1 { font-size: 1.5rem; } h2 { font-size: 1.15rem; margin-top: 2rem; }
  table { border-collapse: collapse; width: 100%; margin-top: .75rem; }
  th, td { text-align: left; padding: .35rem .5rem; border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent); vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .sev-error td:first-child { color: #c0392b; font-weight: 600; }
  .sev-warning td:first-child { color: #b9770e; }
  .sev-info td:first-child { opacity: .8; }
  .urls a { display: inline-block; max-width: 34rem; overflow: hidden; text-overflow: ellipsis; }
  footer { margin-top: 2.5rem; font-size: .85rem; opacity: .75; border-top: 1px solid color-mix(in srgb, currentColor 15%, transparent); padding-top: .75rem; }
  .warn { background: color-mix(in srgb, #b9770e 12%, transparent); padding: .5rem .75rem; border-radius: .4rem; }
</style>
</head>
<body>
<h1>lumen audit — ${escapeHtml(String(report.configSnapshot.seed ?? ''))}</h1>
<p>
  score <strong>${report.summary.score ?? 'n/a'}/100</strong> ·
  ${report.summary.pagesAudited ?? report.pages.length} pages audited${report.summary.pagesSkipped ? `, ${report.summary.pagesSkipped} skipped` : ''} ·
  ${c.error} error / ${c.warning} warning / ${c.info} info ·
  ${escapeHtml(report.startedAt)} → ${escapeHtml(report.completedAt)}
</p>
${report.incomplete ? `<p class="warn">INCOMPLETE run (stopReason: ${escapeHtml(report.stopReason ?? 'unknown')}) — treat every count as a lower bound.</p>` : ''}
<h2>Findings by rule</h2>
${groups.length === 0 ? (siteIssues.length === 0 ? '<p>No findings.</p>' : '<p>No page-rule findings.</p>') : `<table><thead><tr><th>severity</th><th>rule</th><th>pages</th><th>fix</th><th>samples</th></tr></thead><tbody>${rows}</tbody></table>`}
${siteSection}
<h2>Pages</h2>
<table><thead><tr><th>URL</th><th>status</th><th>score</th><th>title</th></tr></thead><tbody>${pages}</tbody></table>
${agentsSection}
${matrixSection}
${policySection}
${botWallSection}
<footer>
  Generated by lumen v${escapeHtml(UA_VERSION)} — static renderer, no JavaScript, no external requests.
  Provenance: every group links its rule (docs anchor); scores weight error 10 / warning 3 / info 0.
  Data attributions: CrUX field data is CC BY 4.0 (Google); Open PageRank data per its terms;
  Tranco list use requires attribution — see the lumen attributions page.${matrixSources}
</footer>
</body>
</html>
`;
};
