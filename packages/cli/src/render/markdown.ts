/**
 * Job-summary Markdown renderer (PRD E1.4 FR-2): score, new/fixed when
 * baselined, top rule groups with fixes — piped by the Action to
 * `$GITHUB_STEP_SUMMARY`.
 */
import type { BaselineDiff } from '@lumen-seo/audit';
import { builtInRuleMetadata, isAiBotWallDetails, isAiCrawlerMatrixDetails, isAiPolicySourcesDetails } from '@lumen-seo/audit';
import type { SiteAuditReport } from '@lumen-seo/core';
import type { AiBotWallDetails } from '@lumen-seo/audit';

export interface MarkdownOptions {
  baseline?: { path: string; diff: BaselineDiff };
}

/**
 * ONE neutraliser for every site-derived value this renderer prints:
 * HTML, pipes, newlines, backslashes, backticks, brackets (links/images),
 * emphasis, and bare-URL autolinks are inert; ordinary text stays readable.
 */
const mdInline = (s: string): string => {
  let out = s
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '&#96;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
    .replace(/\*/g, '&#42;')
    .replace(/_/g, '&#95;')
    .replace(/~/g, '&#126;');
  out = out.replace(/\b(https?):\/\//gi, '$1&#58;//').replace(/\b(www)\./gi, '$1&#46;');
  return out;
};

export const renderMarkdown = (report: SiteAuditReport, o: MarkdownOptions = {}): string => {
  const c = report.summary.countsBySeverity;
  const lines: string[] = [
    '## lumen audit',
    '',
    `- **score:** ${report.summary.score ?? 'n/a'}/100`,
    `- **pages:** ${report.summary.pagesAudited ?? report.pages.length} audited${report.summary.pagesSkipped ? `, ${report.summary.pagesSkipped} skipped` : ''}`,
    `- **issues:** ${c.error} error / ${c.warning} warning / ${c.info} info`,
  ];
  if (report.incomplete) {
    lines.push(`- ⚠️ **incomplete run** (stopReason: ${report.stopReason ?? 'unknown'}) — the comparison is partial`);
  }
  if (o.baseline !== undefined) {
    const d = o.baseline.diff;
    lines.push(
      '',
      `### baseline (\`${o.baseline.path}\`)`,
      '',
      `- **new:** ${d.newIssues.length} (gated) · **existing:** ${d.existingCount} · **fixed:** ${d.fixed.length} · **unknown:** ${d.unknown.length}`,
    );
    if (d.newIssues.length > 0) {
      lines.push('', '| severity | rule | page |', '|---|---|---|');
      for (const i of d.newIssues.slice(0, 10)) {
        lines.push(`| ${mdInline(i.severity)} | \`${mdInline(i.ruleId)}\` | ${mdInline(i.url ?? '')} |`);
      }
      if (d.newIssues.length > 10) lines.push(`| … | +${d.newIssues.length - 10} more | |`);
    }
  }
  const groups = report.summary.byRule ?? [];
  if (groups.length > 0) {
    lines.push('', '### top rules', '', '| severity | rule | pages | fix |', '|---|---|---|---|');
    for (const g of groups.slice(0, 10)) {
      const fix = mdInline(g.fixHint ?? 'no fix hint provided');
      const rule = g.helpUrl !== undefined ? `[\`${mdInline(g.ruleId)}\`](${g.helpUrl})` : `\`${mdInline(g.ruleId)}\``;
      lines.push(`| ${mdInline(g.severity)} | ${rule} | ${g.affectedPages} | ${fix} |`);
    }
  }
  // #59 AC5: site-rule findings with no crawled page row (zero-page runs).
  const siteIssues = report.siteIssues ?? [];
  const allIssues = [...report.pages.flatMap((p) => p.issues), ...siteIssues];
  if (siteIssues.length > 0) {
    lines.push('', '### Site-level findings', '', '| severity | rule | finding | fix |', '|---|---|---|---|');
    for (const i of siteIssues) {
      lines.push(
        `| ${mdInline(i.severity)} | ${mdInline(i.ruleId)} | ${mdInline(i.message)} | ${mdInline(i.fixHint ?? '')} |`,
      );
    }
  }
  // #60 I8: agent groups with spec maturity (older reports without agents render as before).
  if (report.agents !== undefined) {
    const meta = builtInRuleMetadata();
    lines.push('', '### Agents', '', '| Group | Passed | Specs |', '|---|---|---|');
    for (const group of ['access', 'understanding', 'action', 'commerce'] as const) {
      const g = report.agents.groups[group];
      const specs = meta
        .filter((m) => m.agentGroup === group)
        .flatMap((m) => m.specs ?? [])
        .map((s) => `${s.name} [${s.maturity}]`)
        .join(', ');
      const cell = (s: string): string => s.replace(/\|/g, '\\|');
      lines.push(`| ${group} | ${g.total === 0 ? '–' : `${g.passed}/${g.total}`} | ${cell(specs === '' ? '–' : specs)} |`);
    }
    // #60 to-do 4: section per group with its findings and the spec maturity label beside each.
    const metaById = new Map(meta.filter((m) => m.agentGroup !== undefined).map((m) => [m.id, m] as const));
    const maturityLabel = (ruleId: string): string => {
      const labels = [...new Set((metaById.get(ruleId)?.specs ?? []).map((s) => s.maturity))];
      return labels.length === 0 ? '[—]' : `[${labels.join(', ')}]`;
    };
    for (const group of ['access', 'understanding', 'action', 'commerce'] as const) {
      const g = report.agents.groups[group];
      const label = group.charAt(0).toUpperCase() + group.slice(1);
      const findings = allIssues.filter((i) => metaById.get(i.ruleId)?.agentGroup === group);
      const findingCount = findings.length;
      lines.push(
        '',
        `#### ${label} — ${g.total === 0 ? '–' : `${g.passed}/${g.total}`} passed, ${findingCount} finding${findingCount === 1 ? '' : 's'}`,
        '',
      );
      if (findings.length === 0) {
        lines.push(g.total === 0 ? 'No agent rules ran in this group.' : 'No findings.');
      } else {
        for (const i of findings) {
          const message = mdInline(i.message);
          lines.push(
            `- **${i.severity}** \`${i.ruleId}\` ${maturityLabel(i.ruleId)} — ${message}${i.url !== undefined ? ` (${mdInline(i.url)})` : ''}`,
          );
        }
      }
    }
  }
  // #55 R4: the full ai-crawler matrix (one row per data-file token) when the
  // rule ran and left structured evidence; older reports without details render as before.
  const matrixDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiCrawlerMatrixDetails);
  if (matrixDetails !== undefined) {
    lines.push('', '### AI-crawler matrix', '', '| Token | Vendor | Purpose | Allowed | Matched group | Obeys robots.txt |', '|---|---|---|---|---|---|');
    for (const r of matrixDetails.matrix) {
      const obeys =
        r.note !== undefined
          ? `${r.obeysRobots} (${r.note}${r.ipListUrl !== undefined ? `; IP list: ${r.ipListUrl}` : ''})`
          : r.obeysRobots;
      lines.push(
        `| ${mdInline(r.token)} | ${mdInline(r.vendor)} | ${mdInline(r.purpose)} | ${r.allowed ? 'allowed' : 'blocked'} | ${mdInline(r.matchedGroup)} | ${mdInline(obeys)} |`,
      );
    }
    const wafRows = matrixDetails.matrix.filter((r) => r.wafNote !== undefined);
    if (wafRows.length > 0) {
      lines.push('', 'User-triggered fetchers:');
      for (const r of wafRows) lines.push(`- ${mdInline(r.token)}: ${mdInline(r.wafNote ?? '')}`);
    }
  }
  // #56: the AI usage-sources table (older reports without details render as before).
  const policyDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiPolicySourcesDetails);
  if (policyDetails !== undefined) {
    lines.push('', '### AI usage signals', '', '| Source | Scope | Training | Search | Grounding | Maturity | Honored by |', '|---|---|---|---|---|---|---|');
    for (const r of policyDetails.sources) {
      lines.push(
        `| ${mdInline(r.source)} | ${mdInline(r.scope)} | ${mdInline(r.train)} | ${mdInline(r.search)} | ${mdInline(r.grounding)} | ${mdInline(r.maturity)} | ${mdInline(r.honoredBy)} |`,
      );
    }
  }
  // #58 F58: per-token x URL bot-wall status table from structured rows
  // (never details.table, which the sanitizer caps at 2000 chars).
  const botWallDetails = allIssues
    .map((i) => i.evidence.details)
    .find(isAiBotWallDetails) as AiBotWallDetails | undefined;
  if (botWallDetails !== undefined) {
    lines.push('', '### AI bot wall', '', '| Token | URL | HTTP | Size vs baseline | Challenge | 402 | Robots |', '|---|---|---|---|---|---|---|');
    for (const r of botWallDetails.tableRows) {
      lines.push(
        `| ${mdInline(r.token)} | ${mdInline(r.url)} | ${mdInline(r.http)} | ${mdInline(r.size)} | ${mdInline(r.challenge)} | ${mdInline(r.payment)} | ${mdInline(r.robots)} |`,
      );
    }
    if (botWallDetails.caveat !== undefined) lines.push('', mdInline(botWallDetails.caveat));
  }
  return `${lines.join('\n')}\n`;
};
