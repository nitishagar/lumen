# Challenge fixtures (stage 2, I7)

Synthetic pages shaped like real vendor bot-challenge responses. Site-specific
data (ray IDs, site keys, domains) is replaced with `REDACTED`. Each marker's
justification — why the pattern means "challenge", not just "protected":

- `cloudflare-just-a-moment.*` — Cloudflare's managed-challenge interstitial
  uses the exact title `Just a moment...` (high). Title-anchored so prose that
  merely mentions the phrase does not match.
- `cloudflare-turnstile.*` — Cloudflare's Turnstile challenge page pairs the
  title `Verify you are human` with the `challenges.cloudflare.com` widget
  host (high). Both required: the host alone also serves benign widgets.
- `cloudflare-platform.*` — responses served through
  `/cdn-cgi/challenge-platform/` are challenge-orchestration assets (high);
  the fixture also carries `cf-mitigated: challenge`, which wins by table
  order (header precedence case).
- `akamai-denied.*` — Akamai Bot Manager deny pages pair an `Access Denied`
  title with Akamai reference markers on HTTP 403 (medium; status-gated).
- `perimeterx-captcha.*` — PerimeterX/HUMAN captcha assets load from
  `captcha.px-cdn.net`, which only appears on the press-and-hold challenge
  page, never on ordinary protected pages (high).
- `datadome-block.*` — DataDome block pages reference `datadome` assets on a
  non-OK status (medium; status-gated so the benign sensor script on 200
  pages does not match).
- `human-block.*` — HUMAN bot-defence challenge assets reference
  `humansecurity` on a non-OK status (medium; status-gated).
- `hcaptcha-403.*` — an hCaptcha-gated page served as 403 (medium).
  Status-gated: a normal 200 page embedding the same widget is benign
  (false-positive guard in `challenge.test.ts`).
- `recaptcha-503.*` — a reCAPTCHA-gated page served as 503 (medium).
  Status-gated for the same reason as hCaptcha.
- `challenge-200.*` — a JavaScript challenge served with HTTP 200 (high via
  the title marker): status-agnostic markers still classify it.

Sidecar `.json` files carry the input status/headers and the expected
`{vendor, marker}`; the test is fully table-driven over them.
