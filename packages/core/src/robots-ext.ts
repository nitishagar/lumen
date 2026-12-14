/**
 * robots.txt AI-policy extensions (#56): `Content-Signal` (Cloudflare),
 * `Content-Usage` (IETF AIPREF), `License` (RSL) and `Agentmap` (ARD).
 * Pure functions, Workers-safe, no dependencies — the RFC 9651 dictionary
 * reader below is bespoke (~40 lines) because a `structured-headers` package
 * was never licence/bundle vetted. Parsers are TOTAL: malformed input is
 * returned as notes, never thrown.
 */
export type ContentSignalKey = 'search' | 'ai-input' | 'ai-train';
export type ContentUsageCategory = 'train-ai' | 'search';

export interface RobotsExtensionNote {
  level: 'error' | 'info';
  line: number;
  message: string;
  /** Repair guidance for `error` notes (consumed by `robots-invalid`). */
  fixHint?: string;
}

const SIGNAL_FIX = 'write Content-Signal as "search=yes|no, ai-input=yes|no, ai-train=yes|no" inside a User-agent group';
const USAGE_FIX = 'write Content-Usage as "[path] train-ai=y|n, search=y|n" inside a User-agent group';
const LICENSE_FIX = 'give License an absolute https: URL to the license file';
const AGENTMAP_FIX = 'give Agentmap an absolute URL or a same-origin path';
const GROUP_FIX = 'move the line into a User-agent group (extension lines belong to a group)';

export interface ContentSignalUnknown {
  key: string;
  value: string;
  /** `use` is Cloudflare's experimental key; anything else is unknown. */
  label: 'experimental' | 'unknown';
  line: number;
}

export interface ContentSignalValue {
  prefs: Partial<Record<ContentSignalKey, 'yes' | 'no'>>;
  unknown: ContentSignalUnknown[];
  /** 1-based lines of the Content-Signal lines merged into this group. */
  lines: number[];
  raw: string[];
}

export interface ContentUsageValue {
  /** Path scope from attach-05 (`null` = whole group scope). */
  path: string | null;
  prefs: Partial<Record<ContentUsageCategory, 'y' | 'n' | 'unknown'>>;
  raw: string;
  line: number;
}

export interface RobotsExtensionGroup {
  agents: string[];
  startLine: number;
  contentSignals: ContentSignalValue;
  contentUsage: ContentUsageValue[];
}

export interface RobotsExtensionFileEntry {
  url: string;
  line: number;
  raw: string;
}

export interface RobotsExtensions {
  groups: RobotsExtensionGroup[];
  license: RobotsExtensionFileEntry[];
  agentmap: RobotsExtensionFileEntry[];
  notes: RobotsExtensionNote[];
}

const SIGNAL_KEYS: ReadonlySet<string> = new Set(['search', 'ai-input', 'ai-train']);
const USAGE_CATEGORIES: ReadonlySet<string> = new Set(['train-ai', 'search']);
/** Directives that are group rules for the RFC 9309 group walk (split groups). */
const GROUP_RULE_DIRECTIVES: ReadonlySet<string> = new Set([
  'disallow',
  'allow',
  'crawl-delay',
  'content-signal',
  'content-usage',
]);

/** Split a structured-field dictionary on top-level commas (quotes/parens respected). */
const splitTopCommas = (s: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let inString = false;
  let current = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inString) {
      current += c;
      if (c === '\\') {
        current += s[i + 1] ?? '';
        i += 1;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      current += c;
    } else if (c === '(') {
      depth += 1;
      current += c;
    } else if (c === ')') {
      depth = Math.max(0, depth - 1);
      current += c;
    } else if (c === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts;
};

export interface StructuredMember {
  key: string;
  /** `undefined` for a bare key (structured-field boolean true). */
  value: string | undefined;
  /** True when the value is an inner list `(…)` — tolerated, never a preference. */
  isList: boolean;
}

/** Minimal RFC 9651 dictionary reader: tokens, bare keys, strings; parameters ignored. */
export const parseStructuredDictionary = (value: string): StructuredMember[] => {
  const members: StructuredMember[] = [];
  for (const part of splitTopCommas(value)) {
    // Parameters (`;…`) are ignored — cut at the first top-level semicolon.
    let main = '';
    let inString = false;
    for (let i = 0; i < part.length; i++) {
      const c = part[i]!;
      if (c === '"') inString = !inString;
      if (c === ';' && !inString) break;
      main += c;
    }
    main = main.trim();
    if (main === '') continue;
    // Split key from value at the first top-level `=`.
    let key = '';
    let rawValue: string | undefined;
    inString = false;
    let eq = -1;
    for (let i = 0; i < main.length; i++) {
      const c = main[i]!;
      if (c === '"') inString = !inString;
      if (c === '=' && !inString) {
        eq = i;
        break;
      }
    }
    if (eq === -1) {
      key = main;
    } else {
      key = main.slice(0, eq).trim();
      rawValue = main.slice(eq + 1).trim();
    }
    if (key === '') continue;
    if (rawValue !== undefined && rawValue.startsWith('(')) {
      members.push({ key: key.toLowerCase(), value: undefined, isList: true });
    } else if (rawValue !== undefined && rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      members.push({ key: key.toLowerCase(), value: rawValue.slice(1, -1), isList: false });
    } else {
      members.push({ key: key.toLowerCase(), value: rawValue, isList: false });
    }
  }
  return members;
};

/** True when a Content-Signal line deviates from canonical `k=v, k=v` style (P2). */
const hasSignalStyleDeviation = (directiveSpelling: string, value: string): boolean => {
  if (directiveSpelling !== 'Content-Signal') return true;
  if (/[A-Z]/.test(value)) return true;
  if (/\s=|=\s/.test(value)) return true;
  if (/\s,|,(?!\s)/.test(value)) return true;
  return false;
};

const emptySignalValue = (): ContentSignalValue => ({ prefs: {}, unknown: [], lines: [], raw: [] });

interface SignalLineResult {
  prefs: Partial<Record<ContentSignalKey, 'yes' | 'no'>>;
  unknown: ContentSignalUnknown[];
  notes: RobotsExtensionNote[];
}

/** Parse one Content-Signal value (lenient: yes/no case-insensitive, malformed parts noted). */
const parseSignalLine = (value: string, line: number, directiveSpelling: string): SignalLineResult => {
  const result: SignalLineResult = { prefs: {}, unknown: [], notes: [] };
  if (value === '') {
    result.notes.push({ level: 'error', line, message: 'Content-Signal has no value', fixHint: SIGNAL_FIX });
    return result;
  }
  if (hasSignalStyleDeviation(directiveSpelling, value)) {
    result.notes.push({ level: 'info', line, message: 'Content-Signal uses non-standard spacing or casing (parsed leniently)' });
  }
  const members = parseStructuredDictionary(value);
  if (members.length === 0) {
    result.notes.push({ level: 'error', line, message: 'Content-Signal has no readable preferences', fixHint: SIGNAL_FIX });
    return result;
  }
  const seen = new Set<string>();
  for (const member of members) {
    const key = member.key;
    if (seen.has(key)) {
      result.notes.push({ level: 'error', line, message: `Content-Signal key "${key}" repeated (treated as no preference)`, fixHint: SIGNAL_FIX });
      delete result.prefs[key as ContentSignalKey];
      continue;
    }
    seen.add(key);
    if (!SIGNAL_KEYS.has(key)) {
      result.unknown.push({ key, value: member.value ?? '', label: key === 'use' ? 'experimental' : 'unknown', line });
      if (key === 'use') {
        result.notes.push({ level: 'info', line, message: 'Content-Signal key "use" is experimental (Cloudflare managed robots.txt)' });
      } else {
        result.notes.push({ level: 'error', line, message: `Content-Signal has an unknown key "${key}"`, fixHint: SIGNAL_FIX });
      }
      continue;
    }
    if (member.value === undefined || member.isList) {
      result.notes.push({ level: 'error', line, message: `Content-Signal key "${key}" has no value`, fixHint: SIGNAL_FIX });
      continue;
    }
    const folded = member.value.toLowerCase();
    if (folded !== 'yes' && folded !== 'no') {
      result.notes.push({ level: 'error', line, message: `bad value for ${key}: "${member.value}" (expected yes or no)`, fixHint: SIGNAL_FIX });
      continue;
    }
    result.prefs[key as ContentSignalKey] = folded;
  }
  return result;
};

export interface ContentUsageLineResult {
  path: string | null;
  prefs: Partial<Record<ContentUsageCategory, 'y' | 'n' | 'unknown'>>;
  notes: RobotsExtensionNote[];
}

/**
 * Parse one Content-Usage value, robots.txt line or HTTP header alike
 * (P7/P8/P10/P11/P13; the header path is reused by `extractAiSignals`).
 */
export const parseContentUsageValue = (value: string, line: number): ContentUsageLineResult => {
  const result: ContentUsageLineResult = { path: null, prefs: {}, notes: [] };
  const trimmed = value.trim();
  if (trimmed === '') {
    result.notes.push({ level: 'error', line, message: 'Content-Usage has no value', fixHint: USAGE_FIX });
    return result;
  }
  let dictText = trimmed;
  const firstSpace = trimmed.search(/\s/);
  if (firstSpace !== -1) {
    const head = trimmed.slice(0, firstSpace);
    if (head.startsWith('/')) {
      result.path = head;
      dictText = trimmed.slice(firstSpace).trim();
      if (dictText === '') {
        result.notes.push({ level: 'error', line, message: `Content-Usage for ${head} states no preferences`, fixHint: USAGE_FIX });
        return result;
      }
    }
  }
  const members = parseStructuredDictionary(dictText);
  if (members.length === 0) {
    result.notes.push({ level: 'error', line, message: 'Content-Usage has no readable preferences', fixHint: USAGE_FIX });
    return result;
  }
  for (const member of members) {
    const key = member.key;
    if (!USAGE_CATEGORIES.has(key)) {
      result.notes.push({ level: 'info', line, message: `Content-Usage category "${key}" is not in AIPREF vocab-07 (ignored)` });
      continue;
    }
    if (member.value === 'y' || member.value === 'n') {
      result.prefs[key as ContentUsageCategory] = member.value;
    } else {
      // Bare keys (structured-field booleans), other tokens, strings and
      // inner lists are well-formed but state no y/n preference (P10/P13).
      result.prefs[key as ContentUsageCategory] = 'unknown';
      if (member.value !== undefined && !member.isList) {
        result.notes.push({ level: 'info', line, message: `Content-Usage value for ${key} is not y/n (treated as unknown)` });
      }
    }
  }
  return result;
};

/**
 * Walk a robots.txt body the RFC 9309 way (consecutive User-agent lines open
 * a group) and lift the four AI-policy extensions, with 1-based line numbers.
 * BOM/CRLF-safe; total (never throws on hostile input).
 */
export const parseRobotsExtensions = (body: string, baseUrl: string): RobotsExtensions => {
  const groups: RobotsExtensionGroup[] = [];
  const license: RobotsExtensionFileEntry[] = [];
  const agentmap: RobotsExtensionFileEntry[] = [];
  const notes: RobotsExtensionNote[] = [];
  const text = body.startsWith('\uFEFF') ? body.slice(1) : body;
  let current: RobotsExtensionGroup | null = null;
  let sawRule = false;

  const lines = text.split(/\r\n|\r|\n/);
  for (let n = 0; n < lines.length; n++) {
    const lineNo = n + 1;
    const line = lines[n]!.trim();
    if (line === '' || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue; // not a directive line — robots-invalid judges it
    const directiveSpelling = line.slice(0, colon).trim();
    const directive = directiveSpelling.toLowerCase();
    const rawValue = line.slice(colon + 1).trim();
    if (directive === 'user-agent') {
      if (current === null || sawRule) {
        current = { agents: [rawValue], startLine: lineNo, contentSignals: emptySignalValue(), contentUsage: [] };
        groups.push(current);
        sawRule = false;
      } else {
        current.agents.push(rawValue);
      }
      continue;
    }
    if (directive === 'license' || directive === 'agentmap') {
      // File-level (RSL/ARD): valid anywhere, never group errors.
      const value = rawValue.replace(/\s+#.*$/, '').trim();
      if (directive === 'license') {
        let ok = false;
        try {
          const parsed = new URL(value);
          ok = parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          ok = false;
        }
        if (value !== '' && ok) {
          license.push({ url: value, line: lineNo, raw: line });
        } else {
          notes.push({ level: 'error', line: lineNo, message: `License is not a URL: "${value.slice(0, 80)}"`, fixHint: LICENSE_FIX });
        }
      } else {
        try {
          const resolved = new URL(value, baseUrl);
          agentmap.push({ url: resolved.href, line: lineNo, raw: line });
        } catch {
          notes.push({ level: 'error', line: lineNo, message: `Agentmap is not a URL: "${value.slice(0, 80)}"`, fixHint: AGENTMAP_FIX });
        }
      }
      continue;
    }
    if (directive === 'content-signal' || directive === 'content-usage') {
      sawRule = true;
      if (current === null) {
        const canonical = directive === 'content-signal' ? 'Content-Signal' : 'Content-Usage';
        notes.push({ level: 'error', line: lineNo, message: `${canonical} outside a user-agent group`, fixHint: GROUP_FIX });
        continue;
      }
      const value = rawValue.split('#', 1)[0]!.trim();
      if (directive === 'content-signal') {
        const parsed = parseSignalLine(value, lineNo, directiveSpelling);
        notes.push(...parsed.notes);
        const target = current.contentSignals;
        target.lines.push(lineNo);
        target.raw.push(line);
        target.unknown.push(...parsed.unknown);
        for (const [k, v] of Object.entries(parsed.prefs)) {
          if (k in target.prefs) {
            notes.push({ level: 'error', line: lineNo, message: `Content-Signal key "${k}" repeated (treated as no preference)`, fixHint: SIGNAL_FIX });
            delete target.prefs[k as ContentSignalKey];
          } else {
            target.prefs[k as ContentSignalKey] = v;
          }
        }
      } else {
        const parsed = parseContentUsageValue(value, lineNo);
        notes.push(...parsed.notes);
        current.contentUsage.push({ path: parsed.path, prefs: parsed.prefs, raw: line, line: lineNo });
      }
      continue;
    }
    if (GROUP_RULE_DIRECTIVES.has(directive)) sawRule = true;
  }
  return { groups, license, agentmap, notes };
};

export type UsagePrefs = Partial<Record<ContentUsageCategory, 'y' | 'n' | 'unknown'>>;

/**
 * Effective Content-Usage prefs for a path (attach-05): applies only to paths
 * the group allows (`allowed` comes from the allow decision); longest path
 * prefix wins per category. `undefined` = the lines do not apply here.
 */
export const effectiveContentUsage = (
  group: RobotsExtensionGroup,
  path: string,
  allowed: boolean,
): UsagePrefs | undefined => {
  if (!allowed) return undefined;
  const result: UsagePrefs = {};
  let matched = false;
  for (const category of USAGE_CATEGORIES) {
    const cat = category as ContentUsageCategory;
    let best: { length: number; value: 'y' | 'n' | 'unknown' } | null = null;
    for (const entry of group.contentUsage) {
      const value = entry.prefs[cat];
      if (value === undefined) continue;
      if (entry.path !== null && !path.startsWith(entry.path)) continue;
      const length = entry.path === null ? -1 : entry.path.length;
      if (best === null || length > best.length) best = { length, value };
    }
    if (best !== null) {
      result[cat] = best.value;
      matched = true;
    }
  }
  return matched ? result : undefined;
};

/**
 * Combine several Content-Usage statements (vocab-07): any `n` wins, then
 * any `y`, else `unknown` when some statement mentions the category.
 */
export const combineUsagePrefs = (...statements: readonly (UsagePrefs | undefined)[]): UsagePrefs => {
  const result: UsagePrefs = {};
  for (const category of USAGE_CATEGORIES) {
    const cat = category as ContentUsageCategory;
    const values = statements.map((s) => s?.[cat]).filter((v): v is 'y' | 'n' | 'unknown' => v !== undefined);
    if (values.length === 0) continue;
    if (values.includes('n')) result[cat] = 'n';
    else if (values.includes('y')) result[cat] = 'y';
    else result[cat] = 'unknown';
  }
  return result;
};
