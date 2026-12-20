/**
 * Job-summary Markdown renderer (PRD E1.4 FR-2): score, new/fixed when
 * baselined, top rule groups with fixes — piped by the Action to
 * `$GITHUB_STEP_SUMMARY`.
 */
import type { BaselineDiff } from '@lumen-seo/audit';
import { builtInRuleMetadata, isAiCrawlerMatrixDetails, isAiPolicySourcesDetails } from '@lumen-seo/audit';
import type { SiteAuditReport } from '@lumen-seo/core';

export interface MarkdownOptions {
  baseline?: { path: string; diff: BaselineDiff };
}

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
        lines.push(`| ${i.severity} | \`${i.ruleId}\` | ${i.url ?? ''} |`);
      }
      if (d.newIssues.length > 10) lines.push(`| … | +${d.newIssues.length - 10} more | |`);
    }
  }
  const groups = report.summary.byRule ?? [];
  if (groups.length > 0) {
    lines.push('', '### top rules', '', '| severity | rule | pages | fix |', '|---|---|---|---|');
    for (const g of groups.slice(0, 10)) {
      const fix = (g.fixHint ?? 'no fix hint provided').replace(/\|/g, '\\|');
      const rule = g.helpUrl !== undefined ? `[\`${g.ruleId}\`](${g.helpUrl})` : `\`${g.ruleId}\``;
      lines.push(`| ${g.severity} | ${rule} | ${g.affectedPages} | ${fix} |`);
    }
  }
  // #59 AC5: site-rule findings with no crawled page row (zero-page runs).
  const siteIssues = report.siteIssues ?? [];
  if (siteIssues.length > 0) {
    const cell = (s: string): string => s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
    lines.push('', '### Site-level findings', '', '| severity | rule | finding | fix |', '|---|---|---|---|');
    for (const i of siteIssues) {
      lines.push(`| ${cell(i.severity)} | ${cell(i.ruleId)} | ${cell(i.message)} | ${cell(i.fixHint ?? '')} |`);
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
  }
  // #55 R4: the full ai-crawler matrix (one row per data-file token) when the
  // rule ran and left structured evidence; older reports without details render as before.
  const matrixDetails = report.pages
    .flatMap((p) => p.issues)
    .map((i) => i.evidence.details)
    .find(isAiCrawlerMatrixDetails);
  if (matrixDetails !== undefined) {
    const cell = (s: string): string => s.replace(/\|/g, '\\|');
    lines.push('', '### AI-crawler matrix', '', '| Token | Vendor | Purpose | Allowed | Matched group | Obeys robots.txt |', '|---|---|---|---|---|---|');
    for (const r of matrixDetails.matrix) {
      const obeys =
        r.note !== undefined
          ? `${r.obeysRobots} (${r.note}${r.ipListUrl !== undefined ? `; IP list: ${r.ipListUrl}` : ''})`
          : r.obeysRobots;
      lines.push(
        `| ${cell(r.token)} | ${cell(r.vendor)} | ${cell(r.purpose)} | ${r.allowed ? 'allowed' : 'blocked'} | ${cell(r.matchedGroup)} | ${cell(obeys)} |`,
      );
    }
  }
  // #56: the AI usage-sources table (older reports without details render as before).
  const policyDetails = report.pages
    .flatMap((p) => p.issues)
    .map((i) => i.evidence.details)
    .find(isAiPolicySourcesDetails);
  if (policyDetails !== undefined) {
    const cell = (s: string): string => s.replace(/\|/g, '\\|');
    lines.push('', '### AI usage signals', '', '| Source | Scope | Training | Search | Grounding | Maturity | Honored by |', '|---|---|---|---|---|---|---|');
    for (const r of policyDetails.sources) {
      lines.push(
        `| ${cell(r.source)} | ${cell(r.scope)} | ${cell(r.train)} | ${cell(r.search)} | ${cell(r.grounding)} | ${cell(r.maturity)} | ${cell(r.honoredBy)} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
};
