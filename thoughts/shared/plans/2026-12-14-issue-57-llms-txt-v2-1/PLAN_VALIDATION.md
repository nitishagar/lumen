# PLAN_VALIDATION — issue #57 llms.txt v2.1 (adversarial)
Verified OK: Lighthouse regexes/branches match llms-txt.js verbatim; thrown set in errors.ts/fetcher.ts covered by L9-L12 (RetryExhaustedError.status optional at errors.ts:100-108; only 429/5xx retryable, fetcher.ts:80); L13 monotone for H1/link/length and start-anchored HTML (only a whitespace-only prefix edge, harmless); config mechanics (budgets.ts:14-19, config.ts:51-64,198-206) correct.

Findings (important):
1. PLAN.md:61,98 "existing external-link tests in run.test.ts must pass unchanged" is false. `grep -n "external\|llms" packages/audit/src/run.test.ts` is empty; it only tests applyCrawlRuleIssues. The tests that pin `fetchExternalLinks` are `rule-pack-acceptance.test.ts:150-190` (cap=1, 405 GET fallback, 5xx). Phase 3 Local omits that file, so the `probeUrls` refactor has no pinning test in the gate. Add the file to the command. Show it fails: break probeUrls and phase-3 Local stays green.
2. PLAN.md:76 `llms-txt-evidence.test.ts` (E-*) tests `fetchLlmsTxt`, a non-exported const in run.ts:227. No export or seam is specified, and `audit()` does not persist evidence. A stranger cannot write E-*. Same for `collectLlmsLinks`. State the export and the test import path.
3. PLAN.md:5 vs :18,:57. "A `# Name`+H2-list file passes" collides with Lighthouse `tooShort` (<50 chars): `# Name\n## Docs\n- [a](https://x.co/a)` is 36 chars, so the verdict is fail. The plan never says whether a Lighthouse fail emits an Issue, or at what severity. I1 (no finding) and I4 cannot both hold. Specify the minimal fixture length and the verdict-to-issue mapping, plus a test that pins it.
4. PLAN.md:38 I7 prefix "first path segment of 200 pages" treats leaf pages (`/about`) as prefixes, so it probes `/about/llms.txt`. It also does not exclude `/` (a duplicate of the root probe). Require ≥2 segments and a trailing-slash prefix. Add S-* cases for the leaf page and for `/`.
5. Request bound (PLAN.md:59,98) is `1+3+2*cap`, but I7 says subpath files get "the same checks" (link checks included). That would be up to 4 link phases, 4×2×cap. Either state that link checks run on the root file only, or share one cap budget, and assert the shared total in a K-* test.
6. PLAN.md:37 `.md`-returns-HTML needs a content type or body, but `probeUrls` is HEAD-first and returns only `{status,error}` (run.ts:211-217). The plan neither extends the outcome shape nor says when to GET. Specify (e.g. HEAD content-type only, or GET for `.md` targets) and the outcome fields. Check the extension is additive for `integrity-crawl.ts` consumers.
7. I8 (PLAN.md:39): `policyLines` "regex list" is not given, so "policy-line" cannot be implemented or failed. The I9 disclaimer text and Ahrefs figure are also not given. The light bundle flags the figures as unverifiable, and I9's criterion is only "acceptance message assertions". Supply the phrases and the exact disclaimer, or an explicit assertion.
8. PLAN.md:94 asserts config test cases "(absent ⇒ no key, accept 25, reject 0 and 1.5)", but `config.test.ts` has no externalLinkCap precedent (grep empty). `configuration.astro:34` lists crawl keys without checkExternal/externalLinkCap, and config-show.ts:19 prints `config.crawl` wholesale. "locate at implement" (PLAN.md:61) defers the work. Name the exact doc line to edit and the config-show expectation.
Nits (3): L13 "fail ⇒ indeterminate" is over-conservative for start-anchored HTML (a definite fail); 2xx non-200 (204/206) is not a table row; the evidence outcome for abort is derivable (`error==='AbortedError'`) but not stated.
Q1-Q3 closed. Phase failing-first and Local lists are otherwise present and name their new test files.

VERDICT: MINOR-FAIL

## Round 2
Resolved: 1 (pinning tests now rule-pack-acceptance.test.ts:151-190, in Phase 3 Local), 2 (exported `llms-evidence.ts` seam), 3 (Lighthouse verdict is a separate info finding, test D-valid-short; spec I1 reworded), 4 (>=2-segment prefixes), 5 (root-only link phase), 6 (getFirst + 2 KB sniff + htmlLike), 8 (config-show/docs specified), L13/2xx/abort nits.
Remaining:
1. PLAN.md:~94 Phase 3 still says "`run.ts`: extract `probeUrls` ... `collectLlmsLinks`" while Phase 1 moves them to `packages/audit/src/llms-evidence.ts`. The extraction therefore lands in Phase 1, and the pinning describe block (rule-pack-acceptance.test.ts) is not in Phase 1's Local command. Fix: either Phase 1 Local includes that file, or the move is explicitly Phase 3.
2. PLAN.md I9: the disclaimer's "97% ... May 2026 (137k domains)" and "Google AI optimization guide, 2 Dec 2026" appear in neither the light bundle nor issue #57 (grep empty; the bundle calls the figures unverifiable). Cite a source or drop the figures. The test checks only that the facts are asserted.
3. Nit: Phase 3 Local contains the duplicated parenthetical "(link phase runs once, for the root file only)".

VERDICT: MINOR-FAIL

## Round 3
Confirmed in PLAN.md: Phase 1 (:76) only moves/exports `fetchLlmsTxt`; `probeUrls`/`collectLlmsLinks`/`pickSubpathPrefixes` are Phase 3 (:93), whose Local (:98) runs rule-pack-acceptance.test.ts; duplicate parenthetical removed; disclaimer figures (:40) attributed to issue #57 and marked not re-verified. Caveat: `gh issue view 57` returned nothing here, so the issue-body claim is taken from the coordinator, not re-checked.

VERDICT: PASS
