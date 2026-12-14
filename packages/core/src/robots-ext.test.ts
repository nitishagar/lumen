/**
 * #56 P-cases: the robots.txt extension parser (pure functions).
 * Case IDs from the issue ride in the test names.
 */
import { describe, expect, it } from 'vitest';
import {
  combineUsagePrefs,
  effectiveContentUsage,
  parseContentUsageValue,
  parseRobotsExtensions,
} from './robots-ext.js';

const BASE = 'https://example.com/';

describe('parseRobotsExtensions (#56 P-cases)', () => {
  it('P1: Content-Signal parses with prefs, line number, no errors', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /', BASE);
    expect(ext.groups).toHaveLength(1);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({ search: 'yes', 'ai-train': 'no' });
    expect(ext.groups[0]!.contentSignals.lines).toEqual([2]);
    expect(ext.notes.filter((n) => n.level === 'error')).toEqual([]);
  });

  it('P2: case/spacing variants parse leniently plus one style note', () => {
    const ext = parseRobotsExtensions('User-agent: *\ncontent-signal:search=YES ,ai-input = no', BASE);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({ search: 'yes', 'ai-input': 'no' });
    expect(ext.notes.filter((n) => n.level === 'error')).toEqual([]);
    const infos = ext.notes.filter((n) => n.level === 'info');
    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toMatch(/spacing or casing/);
  });

  it('P3: use=reference is kept as an unknown key labelled experimental', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Signal: search=yes, use=reference', BASE);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({ search: 'yes' });
    expect(ext.groups[0]!.contentSignals.unknown).toEqual([
      { key: 'use', value: 'reference', label: 'experimental', line: 2 },
    ]);
    expect(ext.notes.filter((n) => n.level === 'error')).toEqual([]);
  });

  it('P4: bad Content-Signal value errors and drops the preference', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Signal: ai-train=maybe', BASE);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({});
    const errors = ext.notes.filter((n) => n.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.line).toBe(2);
    expect(errors[0]!.message).toContain('bad value for ai-train');
  });

  it('P5: Content-Signal before any User-agent errors as outside-a-group', () => {
    const ext = parseRobotsExtensions('Content-Signal: ai-train=no\nUser-agent: *\nAllow: /', BASE);
    const errors = ext.notes.filter((n) => n.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ line: 1, message: 'Content-Signal outside a user-agent group' });
  });

  it('P6: repeated Content-Signal key errors and drops the preference', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Signal: ai-train=no, ai-train=yes', BASE);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({});
    const errors = ext.notes.filter((n) => n.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/repeated/);
  });

  it('P7: Content-Usage without a path yields path null + prefs + line', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Usage: train-ai=n', BASE);
    expect(ext.groups[0]!.contentUsage).toEqual([
      { path: null, prefs: { 'train-ai': 'n' }, raw: 'Content-Usage: train-ai=n', line: 2 },
    ]);
    expect(ext.notes).toEqual([]);
  });

  it('P8: Content-Usage with a path scope', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Usage: /blog/ train-ai=y', BASE);
    expect(ext.groups[0]!.contentUsage).toEqual([
      { path: '/blog/', prefs: { 'train-ai': 'y' }, raw: 'Content-Usage: /blog/ train-ai=y', line: 2 },
    ]);
  });

  it('P9: longest Content-Usage path prefix wins per path', () => {
    const ext = parseRobotsExtensions(
      'User-agent: *\nContent-Usage: / train-ai=n\nContent-Usage: /blog/ train-ai=y',
      BASE,
    );
    const group = ext.groups[0]!;
    expect(effectiveContentUsage(group, '/blog/post', true)).toEqual({ 'train-ai': 'y' });
    expect(effectiveContentUsage(group, '/about', true)).toEqual({ 'train-ai': 'n' });
  });

  it('P10: non-y/n Content-Usage value is unknown, reported as info', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Usage: train-ai=yes', BASE);
    expect(ext.groups[0]!.contentUsage[0]!.prefs).toEqual({ 'train-ai': 'unknown' });
    expect(ext.notes.filter((n) => n.level === 'error')).toEqual([]);
    expect(ext.notes.filter((n) => n.level === 'info')).toHaveLength(1);
  });

  it('P11: unknown Content-Usage category is ignored with a vocab-07 info note', () => {
    const ext = parseRobotsExtensions('User-agent: *\nContent-Usage: train-genai=n', BASE);
    expect(ext.groups[0]!.contentUsage[0]!.prefs).toEqual({});
    const infos = ext.notes.filter((n) => n.level === 'info');
    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toMatch(/not in AIPREF vocab-07/);
  });

  it('P12: any n wins when combining robots + header Content-Usage', () => {
    const robots = parseContentUsageValue('train-ai=y', 2);
    const header = parseContentUsageValue('train-ai=n', 0);
    expect(combineUsagePrefs(robots.prefs, header.prefs)).toEqual({ 'train-ai': 'n' });
    expect(combineUsagePrefs(robots.prefs, undefined)).toEqual({ 'train-ai': 'y' });
  });

  it('P13: bare Content-Usage key is unknown; parameters are ignored', () => {
    const bare = parseContentUsageValue('train-ai', 2);
    expect(bare.prefs).toEqual({ 'train-ai': 'unknown' });
    const params = parseContentUsageValue('train-ai=n;foo=1', 3);
    expect(params.prefs).toEqual({ 'train-ai': 'n' });
    expect(params.notes).toEqual([]);
  });

  it('P14: Content-Usage does not apply on paths the group disallows', () => {
    const ext = parseRobotsExtensions('User-agent: *\nDisallow: /private/\nContent-Usage: train-ai=y', BASE);
    const group = ext.groups[0]!;
    expect(effectiveContentUsage(group, '/private/x', false)).toBeUndefined();
    expect(effectiveContentUsage(group, '/public/x', true)).toEqual({ 'train-ai': 'y' });
  });

  it('P15: valid License parses file-level; a non-URL License errors', () => {
    const ext = parseRobotsExtensions(
      'User-agent: *\nAllow: /\nLicense: https://example.com/license.xml\nLicense: not a url',
      BASE,
    );
    expect(ext.license).toEqual([{ url: 'https://example.com/license.xml', line: 3, raw: 'License: https://example.com/license.xml' }]);
    const errors = ext.notes.filter((n) => n.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.line).toBe(4);
  });

  it('P16: Agentmap resolves against the seed origin, file-level', () => {
    const ext = parseRobotsExtensions('User-agent: *\nAllow: /\nAgentmap: /agentmap.json', BASE);
    expect(ext.agentmap).toEqual([{ url: 'https://example.com/agentmap.json', line: 3, raw: 'Agentmap: /agentmap.json' }]);
    expect(ext.notes).toEqual([]);
  });

  it('P-groups: consecutive User-agent lines open one group; rules split groups', () => {
    const ext = parseRobotsExtensions(
      'User-agent: a\nUser-agent: b\nContent-Signal: search=yes\nDisallow: /x\nUser-agent: c\nContent-Usage: train-ai=n',
      BASE,
    );
    expect(ext.groups.map((g) => g.agents)).toEqual([['a', 'b'], ['c']]);
    expect(ext.groups[0]!.contentSignals.prefs).toEqual({ search: 'yes' });
    expect(ext.groups[1]!.contentUsage).toHaveLength(1);
  });

  it('P-robust: BOM, CRLF and hostile values never throw', () => {
    const ext = parseRobotsExtensions(
      '\uFEFFUser-agent: *\r\nContent-Signal: \r\nContent-Usage: =n\r\nLicense: \r\nAgentmap: :://bad\r\nContent-Signal: search=(a b), "k"=v',
      BASE,
    );
    expect(ext.groups).toHaveLength(1);
    expect(ext.notes.filter((n) => n.level === 'error').length).toBeGreaterThan(0);
  });
});
