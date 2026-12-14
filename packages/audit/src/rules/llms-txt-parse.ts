/**
 * llms.txt v2.1 line parser (#57 P-cases): BOM/CRLF-safe, fence-aware, pure.
 * Reports 1-based lines for: H1/H2 in the preamble, a second H1, a bad
 * `Base URL:`, bad link syntax, and empty sections. `## Optional` yields an
 * info note, never a failure. H3+ lines are content (ignored structurally).
 */
export interface LlmsLink {
  text: string;
  url: string;
  notes?: string;
  line: number;
}

export interface LlmsSection {
  title: string;
  line: number;
  links: LlmsLink[];
}

export interface LlmsProblem {
  line: number;
  code: 'h1-in-preamble' | 'h2-in-preamble' | 'second-h1' | 'bad-base-url' | 'bad-link' | 'empty-section';
  message: string;
}

export interface LlmsNote {
  line: number;
  message: string;
}

export interface LlmsPolicyLine {
  line: number;
  text: string;
}

export interface LlmsParse {
  h1s: { text: string; line: number }[];
  summary: string | null;
  baseUrl: string | null;
  /** Non-blank raw lines before the first H1. */
  preamble: string[];
  sections: LlmsSection[];
  problems: LlmsProblem[];
  notes: LlmsNote[];
  /** #57 Phase 3 (I8): lines stating an AI-use policy (noted, never parsed). */
  policyLines: LlmsPolicyLine[];
}

const H1_RE = /^ {0,3}#\s+(\S.*)$/;
const H2_RE = /^ {0,3}##\s+(\S.*)$/;
/** A `- ` item that parses as `[text](url)` with optional `: notes`. */
const LINK_RE = /^\s*-\s*\[([^\][\r\n]+)\]\(([^)\r\n]+)\)\s*(?::\s*(.+))?$/;

/** I8 policy phrases (exact, case-insensitive): noted as not machine-readable. */
const POLICY_RES = [
  /do not use (it|this|the content)?\s*(for )?(ai )?training/i,
  /ai (crawlers?|bots?|agents?) (may not|must not|are not (allowed|permitted))/i,
  /\bno (ai )?training\b/i,
  /do not (scrape|crawl)/i,
];

/** A robots.txt directive line (I5 robots-copy test; `#` lines are excluded by the caller). */
const ROBOTS_LINE_RE = /^(user-agent|disallow|allow|sitemap|crawl-delay)\s*:/i;

/**
 * I5: the whole body parses as robots.txt — every non-blank non-`#` line is a
 * robots directive, with at least one such line (an empty or heading-only body
 * is never robots-shaped).
 */
export const isRobotsShaped = (body: string): boolean => {
  const lines = body
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  return lines.length > 0 && lines.every((l) => ROBOTS_LINE_RE.test(l));
};

const isAbsoluteHttp = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const parseLlmsTxt = (body: string): LlmsParse => {
  const text = body.startsWith('\uFEFF') ? body.slice(1) : body;
  const lines = text.split(/\r\n|\r|\n/);
  const h1s: LlmsParse['h1s'] = [];
  const sections: LlmsSection[] = [];
  const problems: LlmsProblem[] = [];
  const notes: LlmsNote[] = [];
  const policyLines: LlmsPolicyLine[] = [];
  const summaryLines: string[] = [];
  let baseUrl: string | null = null;
  let baseSeen = false;
  let inFence = false;
  let current: LlmsSection | null = null;
  let pastH1 = false;
  /** Non-blank, non-heading lines before the first H1 (h1-in-preamble trigger). */
  const preambleContent: { line: number; raw: string }[] = [];

  const closeSection = (): void => {
    if (current !== null) {
      sections.push(current);
      current = null;
    }
  };

  for (let n = 0; n < lines.length; n++) {
    const lineNo = n + 1;
    const line = lines[n]!;
    const trimmed = line.trim();
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    // I8: every content line outside fences is eligible (headings and quotes
    // included — a policy phrase there is still policy text).
    if (trimmed !== '' && POLICY_RES.some((re) => re.test(trimmed))) {
      policyLines.push({ line: lineNo, text: trimmed });
    }

    const h1 = H1_RE.exec(line);
    if (h1 !== null) {
      const text = h1[1]!.trim();
      if (!pastH1) {
        pastH1 = true;
        h1s.push({ text, line: lineNo });
      } else {
        h1s.push({ text, line: lineNo });
        problems.push({ line: lineNo, code: 'second-h1', message: `second H1 (first at line ${h1s[0]!.line})` });
      }
      continue;
    }
    const h2 = H2_RE.exec(line);
    if (h2 !== null) {
      const title = h2[1]!.trim();
      if (!pastH1) {
        problems.push({ line: lineNo, code: 'h2-in-preamble', message: 'H2 before the first H1' });
      }
      closeSection();
      current = { title, line: lineNo, links: [] };
      if (title.toLowerCase() === 'optional') {
        notes.push({ line: lineNo, message: '## Optional has no special meaning in llms.txt v2.1' });
      }
      continue;
    }
    if (/^ {0,3}#{3,}\s/.test(line)) {
      continue; // H3+ is content, ignored structurally
    }
    if (trimmed === '') continue;
    if (!pastH1) preambleContent.push({ line: lineNo, raw: line });
    if (trimmed.startsWith('>')) {
      const quote = trimmed.slice(1).trim();
      if (pastH1 && current === null && quote !== '') summaryLines.push(quote);
      continue;
    }
    const baseMatch = /^Base URL:\s*(\S.*)$/i.exec(trimmed);
    if (baseMatch !== null && !baseSeen) {
      baseSeen = true;
      const value = baseMatch[1]!.trim();
      if (isAbsoluteHttp(value)) {
        baseUrl = value.endsWith('/') ? value : `${value}/`;
      } else {
        problems.push({ line: lineNo, code: 'bad-base-url', message: `Base URL is not an absolute http(s) URL: "${value.slice(0, 80)}"` });
      }
      continue;
    }
    if (/^\s*-\s+/.test(line)) {
      const link = LINK_RE.exec(line);
      if (link !== null) {
        const entry: LlmsLink = { text: link[1]!.trim(), url: link[2]!.trim(), line: lineNo };
        if (link[3] !== undefined && link[3].trim() !== '') entry.notes = link[3].trim();
        if (current !== null) current.links.push(entry);
        // Link items outside any section are captured nowhere (v2.1 has no
        // floating lists) but are not problems either.
        continue;
      }
      if (line.includes('[') || line.includes('](')) {
        problems.push({ line: lineNo, code: 'bad-link', message: 'malformed link item' });
      }
      // Plain `- ` bullets without link syntax are ignored (a section holding
      // only those still reports empty-section below).
      continue;
    }
  }
  closeSection();

  // Preamble + empty sections, computed after the walk.
  const firstH1Line = h1s.length === 0 ? null : h1s[0]!.line;
  const preamble: string[] = [];
  if (firstH1Line !== null) {
    for (let n = 0; n < firstH1Line - 1; n++) {
      if (lines[n]!.trim() !== '') preamble.push(lines[n]!);
    }
    // Misplaced headings report their own codes; only non-heading content
    // before the H1 triggers h1-in-preamble.
    if (preambleContent.length > 0) {
      problems.unshift({ line: firstH1Line, code: 'h1-in-preamble', message: `H1 must come first (content at line ${preambleContent[0]!.line})` });
    }
  }
  for (const section of sections) {
    if (firstH1Line !== null && section.line < firstH1Line) continue; // placed before the H1: h2-in-preamble covers it
    if (section.links.length === 0 && section.title.toLowerCase() !== 'optional') {
      problems.push({ line: section.line, code: 'empty-section', message: `section "${section.title}" has no links` });
    }
  }
  problems.sort((a, b) => a.line - b.line);

  return {
    h1s,
    summary: summaryLines.length === 0 ? null : summaryLines.join('\n'),
    baseUrl,
    preamble,
    sections,
    problems,
    notes,
    policyLines,
  };
};
