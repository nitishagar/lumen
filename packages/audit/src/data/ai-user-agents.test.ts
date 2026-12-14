/**
 * #55 D-case battery: the AI user-agent data file's schema is test-enforced
 * (I8). Every test name carries its case ID.
 */
import { describe, expect, it } from 'vitest';
import { robotsMatrixDetailed, SHARED_TRAINING_TOKEN } from '@lumen-seo/core';
import { AI_USER_AGENTS } from './ai-user-agents.js';
import type { AiAgentObeysRobots, AiAgentPurpose } from './ai-user-agents.js';
import { AI_CRAWLER_UAS } from '../rules/ai-search.js';

const PURPOSES: readonly AiAgentPurpose[] = ['training', 'search', 'user-fetch', 'control', 'ads', 'preview', 'generic'];
const OBEYS: readonly AiAgentObeysRobots[] = ['yes', 'no', 'partial', 'unknown', 'n/a'];
const TOKEN_RE = /^[A-Za-z_-]+$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Every token in the issue #55 vendor table, including the shared signal. */
const ISSUE_TABLE_TOKENS = [
  'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'OAI-AdsBot',
  'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'Claude-Agent',
  'Google-Extended', 'Google-CloudVertexBot', 'GoogleOther', 'Google-Agent', 'Google-GeminiNotebook', 'Google-Read-Aloud',
  'Applebot', 'Applebot-Extended',
  'PerplexityBot', 'Perplexity-User',
  'meta-externalagent', 'meta-webindexer', 'meta-externalads', 'meta-externalfetcher', 'facebookexternalhit',
  'Amazonbot', 'Amzn-SearchBot', 'Amzn-User',
  'MistralAI-Training', 'MistralAI-Index', 'MistralAI-User',
  'DuckAssistBot',
  'CCBot',
  'Coherebot',
  'Bytespider',
  '__usage_ai-training',
];

describe('ai-user-agents data file (#55)', () => {
  it('D0: holds every token in the issue table (34 entries)', () => {
    const have = new Set(AI_USER_AGENTS.entries.map((e) => e.token));
    expect(AI_USER_AGENTS.entries).toHaveLength(34);
    for (const token of ISSUE_TABLE_TOKENS) {
      expect(have.has(token), `missing table token ${token}`).toBe(true);
    }
  });

  it('D1: tokens are unique, compared case-insensitively', () => {
    const lowered = AI_USER_AGENTS.entries.map((e) => e.token.toLowerCase());
    expect(new Set(lowered).size).toBe(lowered.length);
  });

  it('D2: each token matches the RFC 9309 product-token pattern', () => {
    for (const e of AI_USER_AGENTS.entries) {
      expect(e.token, `bad token ${e.token}`).toMatch(TOKEN_RE);
    }
  });

  it('D3: purpose and obeysRobots are enum values', () => {
    for (const e of AI_USER_AGENTS.entries) {
      expect(PURPOSES, `${e.token} purpose`).toContain(e.purpose);
      expect(OBEYS, `${e.token} obeysRobots`).toContain(e.obeysRobots);
    }
  });

  it('D4: sourceUrl and ipListUrl (when present) start with https://', () => {
    for (const e of AI_USER_AGENTS.entries) {
      expect(e.sourceUrl.startsWith('https://'), `${e.token} sourceUrl`).toBe(true);
      if (e.ipListUrl !== undefined) {
        expect(e.ipListUrl.startsWith('https://'), `${e.token} ipListUrl`).toBe(true);
      }
    }
  });

  it('D5: verifiedOn is an ISO date no later than the file asOf', () => {
    expect(AI_USER_AGENTS.asOf).toMatch(ISO_DATE_RE);
    for (const e of AI_USER_AGENTS.entries) {
      expect(e.verifiedOn, `${e.token} verifiedOn`).toMatch(ISO_DATE_RE);
      expect(Number.isNaN(Date.parse(e.verifiedOn)), `${e.token} parses`).toBe(false);
      expect(e.verifiedOn <= AI_USER_AGENTS.asOf, `${e.token} not in the future`).toBe(true);
    }
  });

  it('D6: every fallbackTo value is a plain product token', () => {
    for (const e of AI_USER_AGENTS.entries) {
      for (const f of e.fallbackTo ?? []) {
        expect(f, `${e.token} fallback`).toMatch(TOKEN_RE);
      }
    }
    // the documented fallbacks exist
    expect(AI_USER_AGENTS.entries.find((e) => e.token === 'Applebot')?.fallbackTo).toContain('Googlebot');
    expect(AI_USER_AGENTS.entries.find((e) => e.token === 'Google-CloudVertexBot')?.fallbackTo).toContain('Googlebot');
  });

  it('U13 (full sweep): robotsMatrixDetailed over every data-file token never crashes', () => {
    const body = 'User-agent: SomeUnknownBot\nDisallow: /';
    const rows = robotsMatrixDetailed(body, 'https://example.com/', AI_USER_AGENTS.entries);
    expect(rows).toHaveLength(AI_USER_AGENTS.entries.length);
    for (const r of rows) {
      expect(r.allowed, r.token).toBe(true);
      expect(r.matchedGroup, r.token).toBe('none');
    }
    expect(rows.find((r) => r.token === SHARED_TRAINING_TOKEN)?.preference).toBe('unset');
  });

  it('D7: deprecated AI_CRAWLER_UAS still holds today\u2019s exact 10 tokens', () => {
    expect([...AI_CRAWLER_UAS.training]).toEqual(['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'Bytespider']);
    expect([...AI_CRAWLER_UAS.retrieval]).toEqual(['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'PerplexityBot']);
  });
});
