# IMPLEMENTATION_VALIDATION — issue #57 llms.txt v2.1

## Round 1 (implementer self-review — no separate reviewer was run; the checklist below is the evidence)

Verified OK (against the issue text, read via `gh issue view 57` during Phase 3 — this closes the PLAN_VALIDATION Round 3 caveat):
- Issue acceptance criteria, each with a passing test: `# Name`+H2 passes (D5 + e2e minimal-pass); H2-in-preamble / two-H1 / bad-`Base URL:` findings carry lines (P-*, D6, e2e); 5xx/429/HTML verdicts equal the Lighthouse port and 4xx is n/a (L1–L14 + D-snippet); HTML catch-all and robots-copy detected as warnings (D1/D9 + D-severity); broken same-origin links reported within the cap and limiter (K-*, K-bound); `## Optional` is info-only (D-optional); absent stays info (D-absent + D-severity).
- Invariants: I1/I2 parser (P-*); I3 outcomes (E-*); I4 port (L-* + byte-identical regexes, Phase 1 box); I5 warning/warning/info (D1/D9/D10/D-severity); I6 bounded polite links (K-*, `llmsTxtLinkCap ?? 50`, same limiter, abort→`aborted` reasons); I7 top-3 prefixes ≥2 segments (S-*, K-bound proves root-only link phase); I8 noted-not-parsed + robots comparison, no recommendation (policy tests); I9 disclaimer facts + no ranking claim (D-disclaimer); I10 rules-reference + config docs + MCP parity + fixHint gate (validate green).
- Request bound: K-bound observes 1 + 2 + 5 fetches at cap 5 with subpath links unprobed; 405 fallbacks stay within the plan's `1 + 3 + 2*cap`.
- Extraction safety: `fetchExternalLinks` delegates to `probeUrls` (HEAD path logic identical); the external-link acceptance block passes unedited.
- Failing-first is real: 33 tests across 5 files failed pre-code (missing exports + absent behavior), 45 pre-existing tests stayed green in the same run.
- `grep -rn llmsShapeOk packages site` returns nothing (done-means check from the order doc).
- Test edits justified, not weakened: (1) two e2e fixtures route `/a → 200` because the new link phase checks the previously-unchecked fixture link — the asserted intent (pass / line number) is unchanged; (2) D-severity corrected from info-only to warning-for-broken-deployments because the old assertion contradicted issue §4 and I5 (the spec wins over the test); (3) the absent fixHint drops the blockquote (v2.1 killed that requirement).
- Deviations from PLAN.md are all recorded as Amendments in the same change (AGENTS.md scope, no v2 table, I5 escalation, Phase 2 remainder, merged verdict, unchecked reasons).

Findings:
1. (minor, fixed) `llms-evidence.ts` catch-block comment misdescribed the `?? false` narrowing mechanism; reworded to state the TS2367 cause accurately.

Observations (non-blocking, no change):
- Fragment-only-distinct link URLs (`/a#f1` vs `/a#f2`) probe separately; bounded and correct, merely not deduped.
- The `llms_txt_check_aborted` run-level warning has no dedicated test (same untested status as the pre-existing line it generalizes); the abort evidence mapping IS pinned (K-abort).
- Broken-link findings stay info (the issue mandates warning only for the two §4 deployments); escalating them would be invention.

VERDICT: PASS
