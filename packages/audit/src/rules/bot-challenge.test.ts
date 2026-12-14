import { describe, expect, it } from 'vitest';
import { botChallenge } from './bot-challenge.js';
import { makePage } from '../testing/page.js';

describe('bot-challenge rule (stage 2 phase 3)', () => {
  it('reports a warning naming the vendor when the page served a challenge', async () => {
    const rule = botChallenge('warning');
    const issues = await rule.check({
      ...makePage('<html><body>challenge</body></html>', { status: 403 }),
      challenge: { vendor: 'cloudflare', marker: 'just-a-moment', confidence: 'high' },
    }, {});
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ ruleId: 'bot-challenge', severity: 'warning' });
    expect(issues[0]!.message).toContain('cloudflare');
    expect(issues[0]!.message).toContain('content was not audited');
    expect(issues[0]!.fixHint).toBeTruthy();
    expect(issues[0]!.evidence.details).toMatchObject({ vendor: 'cloudflare', marker: 'just-a-moment' });
  });

  it('stays silent when no challenge was detected', async () => {
    const rule = botChallenge('warning');
    const issues = await rule.check(makePage('<html><body>normal</body></html>'), {});
    expect(issues).toEqual([]);
  });
});
