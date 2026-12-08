# CareRelay

**A consent-aware care network you can actually explore.** Follow one synthetic patient request between agents, then open eleven original care websites under a single origin.

This is the **portfolio demo branch**. It has no backend, database, private infrastructure, required API key or real patient data. All organisations, accounts and clinical activity are fictional. This is an engineering prototype, not medical advice or a production healthcare product.

## Open the demo

[Open the live network demo](https://care-relay-demo-git-demo-hypers-projects-e55131ba.vercel.app/) · [Run it locally](#run-locally) · [Verify the build](#verify)

The root page is a **13-step interactive relay**: a patient request travels through CareID, care discovery, consent, diagnostics, three pharmacies, blood services and insurance before returning to one timeline. Play, pause, step through it, or jump between its eight chapters. Reduced-motion preferences are respected.

| Route | Original site | What to try |
| --- | --- | --- |
| `/` | Network walkthrough | Animated agent-to-agent transcript and interactive consent card |
| `/hub/` | CareRelay Patient Hub | CareID sign-in, next steps, visits, family records, grants and claims |
| `/registry/` | Alderbrook Care Registry | Provider verification, CareID and sharing registry |
| `/hospital/` | Alderbrook General Hospital | Departments, specialists, beds and appointment workflows |
| `/clinic/` | Willow Street Family Clinic | GP visits, prescriptions and test orders |
| `/lab/` | Clearpath Diagnostics | Tests, fasting slots, home collection and reports |
| `/pharmacy-linden/` | Linden Pharmacy | Compounding, counselling and local stock |
| `/pharmacy-harbour/` | Harbourside Chemist | Delivery, lockers and click-and-collect |
| `/pharmacy-oakfield/` | Oakfield 24h Pharmacy | Overnight care and emergency supply |
| `/bloodbank/` | Alderbrook Blood Centre | Component stock and hospital blood supply |
| `/donors/` | Alderbrook Donor Circle | Donor eligibility, matching and donation visits |
| `/insurer/` | Meridian Health Mutual | Coverage, claims and pre-approval decisions |

Every provider page retains its own design and client-side interactions. A small **CareRelay** tab returns to the network map. No site is an iframe of another.

### Start with this account

```text
CareID:   CR-1003
Password: demo-rossi
```

Maria Rossi has a dependant (Luca), a clinic prescription, a lab result, a pending sharing request, an insurer message and a prepared claim basket. `CR-1001 / demo-morgan` is a second independent account. Try the tabs **Home**, **Visits**, **My records** and **Claims**. Both passwords are public demo fixtures, not credentials.

## What runs where

```text
                           / (network map + relay)
                                   │
             ┌─────────────────────┴─────────────────────┐
             │                                           │
     /hub/   original patient hub               /hospital/ … ten providers
             │                                           │
   same-origin /<org>/api/…                      local sample stores
             │                                           │
   in-browser fixture network                     client-side controls
             │                                           │
             └──────────── no live backend ──────────────┘
```

- `scripts/build-demo.mjs` copies only browser files from `sites/<key>/` to `dist/<key>/`.
- The ten provider sites use their existing **local sample-data stores**. The optional live-store probe is disabled in the built output, so no eight-second timeout or unavailable-data warning interrupts the demo.
- `demo/static/demo-api.js` answers the hub’s same-origin API paths with sample records. It supports the demo sign-ins, patient and dependant switching, care reads, profile/grant/basket views, common writes, finders and slots. Demo answers appear with current-relative dates.
- The hub’s agent manifest uses the runtime’s **deterministic browser mock**, never an external model provider. This mock does not provide open-ended clinical intelligence. An **AI provider key is not included or required** for ordinary page workflows.
- The landing relay is an explicit scripted protocol illustration, not a claim that a live clinical network is running.
- The only third-party assets are the original Google Fonts stylesheets and font files. Application data and sample API responses stay in the browser.

## Run locally

No dependencies are needed to build. Node 22 or 24 works.

```bash
git switch demo
node scripts/build-demo.mjs
node scripts/serve-static.mjs dist --port 8080
# Open http://127.0.0.1:8080/
```

Or keep the VM clean and use Docker:

```bash
git switch demo
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/app" -w /app node:24-alpine node scripts/build-demo.mjs

docker build -f demo/Dockerfile -t carerelay-demo .
docker run --rm -p 8080:8080 carerelay-demo
# Open http://127.0.0.1:8080/
```

The Docker image contains only the generated static site and a small unprivileged server. It has no secrets, package installation or outbound client.

## Verify

Run the dependency-free build and JavaScript checks in Docker:

```bash
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/app" -w /app node:24-alpine \
  sh -c 'node scripts/build-demo.mjs && node --check demo/static/demo-api.js && node --check demo/landing/relay.js'
```

The Playwright smoke test launches the built static site, checks the relay at desktop and mobile widths, loads all eleven sites, signs in with CareID, opens the core tabs, loads sample data across ten organisations, and fails on an uncaught browser error or a non-font external request.

```bash
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -v "$PWD:/app" -w /app mcr.microsoft.com/playwright:v1.49.1-noble \
  sh -c 'npm install --prefix /tmp/pw --no-package-lock --no-audit --no-fund playwright@1.49.1 && node demo/tests/check-demo.mjs'
```

Screenshots are written to `demo-results/` (gitignored). Original source/API test suites remain available on `main`; this branch intentionally deploys none of those backends.

## Deploy to Vercel

Connect the repository and select the **`demo`** branch. `vercel.json` supplies all settings:

| Setting | Value |
| --- | --- |
| Build command | `node scripts/build-demo.mjs` |
| Output directory | `dist` |
| Install command | None |
| Environment variables | None |
| Serverless functions | None |

Pushing `demo` creates the complete site as one static deployment. Batch changes before pushing if using a deployment-limited plan. `main` retains the source and API projects and has automatic deployment disabled.

## Repository map (this branch)

| Path | Purpose |
| --- | --- |
| `demo/landing/` | Network-map landing page, responsive styling and relay animation |
| `demo/static/demo-api.js` | Browser-local sample network used by the original hub |
| `demo/static/ribbon.js` | Way back to the map from provider sites |
| `demo/tests/check-demo.mjs` | Playwright smoke checks and browser screenshots |
| `demo/Dockerfile` | Reproducible Docker build and unprivileged static runtime |
| `scripts/build-demo.mjs` | Single-origin static assembly, exclusions and local-data patches |
| `sites/` | Original eleven frontends and full prototype server source |
| `scripts/serve-static.mjs` | Dependency-free local development server |

## Privacy and scope

- No Tailscale, private hosts, deployment credentials, hospital systems or real accounts are used.
- Do not put private configuration, API keys or real medical records in this branch.
- The native backend source is retained for study under `sites/*/server/`, but is excluded from the built and deployed static site. It requires a separately configured local PostgreSQL environment and is **not** part of this demo.
- Consent cards and sample writes demonstrate the interaction contract; they are not production security guarantees or clinical validation.
- No open-source licence is asserted by this release. Third-party and vendored notices remain in place.

All patients, organisations, phone numbers, email addresses and clinical records are synthetic fixtures.
