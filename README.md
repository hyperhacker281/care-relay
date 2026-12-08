# CareRelay · static provider demo

A polished, entirely synthetic hospital experience for the CareRelay portfolio. This branch
is intentionally not the distributed source release: it contains one provider frontend,
its local scenario store, and no backend, AI runtime, partner connection or live account.

[Open the hosted demo](https://care-relay-demo-vert.vercel.app) · [Run it locally](#run-locally) · [Verify the claims](#verify)

![CareRelay provider demo](docs/demo-preview.png)

## Run locally

Node 22, with no package installation or environment variables:

```bash
git switch demo
node scripts/serve-static.mjs . --port 8080
# http://127.0.0.1:8080/
```

Any ordinary static HTTP server also works; serve `.js` files as JavaScript. Opening the
HTML as a `file://` URL is not recommended because ES-module behavior varies by browser.

## Try it

1. Review the synthetic emergency wait and bed board on **About**.
2. Open **Care & availability**, filter clinic times and expand a department.
3. Switch between dark and light signage using the masthead button.
4. Open **Front desk demo** and enter `front-desk-demo`.
5. Update the fictional emergency status, complete a synthetic visit, or record a blood
   request. The public status board and local tables update without a server.
6. Optional: reload and sign in again to see that local changes persist.
7. Choose **Reset demo data** and confirm to restore the initial scenario.

The visible code is not authentication. Synthetic IDs and measurements are generated
locally and stored only in this browser profile's local storage. If storage is blocked,
the workflow still operates in memory. Clearing browser site data also removes it.

## Privacy and network behavior

- No analytics, remote fonts, external images, backend URLs, patient hub, partner links,
  AI provider settings, BYOK fields, signing keys or API tokens.
- No `fetch`, `XMLHttpRequest`, WebSocket, EventSource or third-party runtime in the demo
  code. Core interactions are pure JavaScript over local fixtures and local storage.
- Vercel sets a Content Security Policy with `connect-src 'none'`, `font-src 'self'` and
  no remote default sources. It also sets `Referrer-Policy: no-referrer` and `nosniff`.
- No real patient or account is represented. Synthetic clinicians and organization names
  are part of the fictional Alderbrook scenario.

This is a UI prototype, not medical advice or a production clinical service. It does not
demonstrate live booking, cross-provider delivery, identity verification or compliance.

## Verify

Unit tests exercise the local store with a fixed clock and in-memory storage:

```bash
node --test "tests/demo-store.test.mjs"
```

The optional browser journey uses Playwright without adding a dependency to this branch:

```bash
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
PLAYWRIGHT_CHROMIUM=/path/to/chromium \
BASE_URL=http://127.0.0.1:8080 \
node tests/browser-demo.mjs
```

The browser check blocks every non-local request and records an error if one is attempted.
It checks department and slot interaction, theme, wrong-code refusal, sign-in, status update,
visit completion, blood request, persistence across reload, and final reset. It writes
`docs/demo-preview.png` after resetting to the clean starting state.

## Static deployment

`vercel.json` is Vercel's native static configuration. There is deliberately **no `public`
property**. `/provider` rewrites to the root HTML, normal static files serve directly, and
security headers apply to every path. `git.deploymentEnabled.main` is `false` and
`git.deploymentEnabled.demo` is `true`; the source `main` branch separately disables its
own deployment. No build command, install step or environment variable is needed.

`.vercelignore` excludes tests, the local server script and this document. Do not copy the
source branch's native `sites/*/server/` trees into this demo project.

## Key files

| Path | Role |
| --- | --- |
| `index.html` | Accessible provider page and front-desk markup |
| `styles.css` | Responsive hospital-wayfinding design and local system fonts |
| `js/hospital-store.js` | Synthetic state, validated local writes, persistence and reset |
| `js/hospital-page.js` | Page rendering and interaction handlers |
| `js/hospital-rules.js` | Source-derived pure validation and display rules |
| `sections.js` | Keyboard-accessible tab navigation |
| `scripts/serve-static.mjs` | Dependency-free local HTTP server with correct MIME types |
| `tests/` | Fixed-clock store tests and outbound-blocked browser journey |
