# CareRelay

**A provider-centred prototype for consent-aware coordination across independent care
services.** CareRelay explores how a patient hub, hospital, clinic, pharmacies, laboratory,
blood centre, donor circle, insurer and trust registry could exchange only the information
needed for a task—without turning one static website into the owner of the whole network.

The repository contains the complete prototype source on `main` and a deliberately smaller,
fully synthetic provider demo on the local `demo` branch. All organisations and activity
are fictional. This is not medical advice, a production healthcare product, or a claim of
HIPAA compliance.

[Open the hosted provider demo](https://care-relay-demo-vert.vercel.app) · [Run it offline](#run-the-offline-provider-demo) · [Architecture](#architecture)

![Alderbrook General Hospital synthetic provider demo](docs/demo-preview.png)

## What is implemented

- **Eleven distinct static frontends:** patient hub, trust registry, hospital, clinic,
  blood centre, donor circle, laboratory, insurer and three pharmacies.
- **Ten native Node 22 APIs:** every organisation except the browser-only patient hub has
  its own `server/` manifest, in-memory test repository, PostgreSQL repository and Compose
  topology. The APIs use only the pinned `pg` runtime dependency.
- **Local-data page fallbacks:** provider pages can render their fictional organisation
  data when an API is unavailable. The hosted portfolio demo uses this approach only—there
  is no hidden hosted database.
- **Care workflows in source:** appointment and slot reads, staff workspaces, prescribing,
  referrals, diagnostic orders, blood requests, prescription routing, claim baskets and
  insurer rules. Exact behavior and endpoint shapes are documented beside each site.
- **Agent runtime source:** each original site includes its generated agent manifest and a
  vendored browser runtime for visitor-configured AI providers and cross-site action
  bridges. This is prototype machinery, not a requirement for the offline portfolio demo.
- **Resettable synthetic demo:** the `demo` branch turns the hospital into a responsive,
  keyboard-navigable provider site with department details, visitor information, local
  front-desk activity and a reset control. It needs no account, API key or remote service.

## Architecture

```text
Browser-only patient hub ── CareID token ──▶ provider API ──▶ that provider's PostgreSQL
        │                                      │
        │ consent-gated public action calls    │ signed server-to-server messages
        ▼                                      ▼
Independent static provider sites         registry / another provider API
        │                                      │
        └── optional visitor AI runtime        └── outbox and delivery status
```

Each organisation owns a folder, UI, API and database schema. Sites share conventions and
message contracts rather than importing one another's runtime data. Public bridge reads
and private patient API calls are different trust paths; see
[Privacy and security notes](docs/privacy-and-security.md).

**Verification scope:** the source describes the intended distributed design. This release
does not claim that every cross-site journey, external AI provider, deployment or delivery
integration was retested end to end. The hosted demo is explicitly one local provider site,
not a live multi-site network.

## Run the offline provider demo

Use Node 22. No install, environment variables, database or AI key is needed.

```bash
git switch demo
node scripts/serve-static.mjs . --port 8080
# open http://127.0.0.1:8080/
```

Explore **What we offer**, open a department, switch between light and dark signage, then
open the **Front desk demo**. The visible code is a demo convenience, not real
authentication. Complete a synthetic visit or create a blood request, then use **Reset demo
data**. Changes stay in the current browser's local storage and the demo makes no core-flow
network requests beyond its own static assets.

Return to the full source with:

```bash
git switch main
```

## Explore the original hospital source

From `main`, this renders the hospital's static content and its established public-data
fallback. Unlike the `demo` branch, the original page retains its agent runtime, partner
links and same-origin API probing; staff workspaces require their native backend.

```bash
node scripts/serve-static.mjs sites/hospital --port 8081
# open http://127.0.0.1:8081/
```

The optional native hospital API requires Node 22, Docker Compose and a local database
password. Its server tests use an in-memory repository and do not require PostgreSQL.

```bash
cd sites/hospital/server
npm ci
npm test
cp .env.example .env       # fill DB_PASSWORD and optional settings locally; never commit .env
docker compose --env-file .env up --build
```

Compose deliberately publishes no API or database host port. Attach your own local reverse
proxy to the Compose `default` network, or add a loopback-only API port mapping when you
need to exercise it from the host. Leave signing keys unset to inspect the API without
sending signed messages; outbound registry/donor URLs must be configured only for systems
you intend to test. Keep `ALLOWED_ORIGINS` appropriate to your local client.

Other provider backends follow the same `npm ci && npm test` and Compose pattern. Consult
`SITE=<name>` paths below and each site's README for endpoints and site-specific variables.
Every `server/.env.example` is placeholder-only; empty values are not credentials.

## Tests

Node 22 is required by every API manifest. From the repository root:

```bash
# Static hospital page, browser stores and action-bridge unit tests (no services needed).
node --test "sites/hospital/tests/*.test.mjs"

# Native hospital API tests using the in-memory repository.
(cd sites/hospital/server && npm ci && npm test)

# All ten native API suites.
for site in registry hospital clinic bloodbank donors lab insurer \
  pharmacy-linden pharmacy-harbour pharmacy-oakfield; do
  (cd "sites/$site/server" && npm ci && npm test) || exit 1
done

# Check generated agent-network files against their HOCON sources.
node vendor/agentify-website/scripts/build_network.mjs \
  sites/hospital/alderbrook_general_hospital.hocon \
  --manifest sites/hospital/agent-manifest.json --check
```

The standalone portfolio browser check lives on `demo` and covers static asset loading,
department interaction, front-desk sign-in, a synthetic write, reset and blocked outbound
requests. See the demo README for its command. Do not use `tests/e2e/live.mjs` against a
deployment you do not own; it is a live-environment test harness, not the offline check.

## Repository map

| Path | Contents |
| --- | --- |
| `sites/hub/` | Browser-only patient hub and CareID session logic |
| `sites/registry/` | Provider registry, verification and CareID token source |
| `sites/hospital/` | Alderbrook General Hospital site, staff flows and API |
| `sites/clinic/` | Willow Street Family Clinic |
| `sites/bloodbank/`, `sites/donors/` | Blood inventory, reservations and donor requests |
| `sites/pharmacy-*/` | Three independent pharmacy experiences and APIs |
| `sites/lab/`, `sites/insurer/` | Diagnostics and patient-submitted coverage workflows |
| `sites/*/server/` | Native Node 22 HTTP API, PostgreSQL adapter, tests and Compose file |
| `sites/*/runtime/` | Generated/vendored optional agent browser runtime |
| `docs/` | Architecture contracts, design notes, public verification keys and audit notes |
| `vendor/agentify-website/` | Vendored agent tooling and its own Apache-2.0 notice |
| `scripts/serve-static.mjs` | Dependency-free local static server with JS/MJS MIME types |
| `tests/e2e/` | Original live-environment harness; not used by the offline demo |

## Deployment and safety boundaries

- Automatic Vercel deployment from `main` is disabled in root `vercel.json`; individual
  source-site configs also keep deployment disabled and exclude native servers/tests.
- `demo` has a separate root `vercel.json` for static files. It has no server directory,
  API rewrite, live hub link, visitor AI key field or private-host configuration.
- Do not point the demo at the native backend. Run backends only in an environment you
  control, with explicit credentials, origin allow-lists and outbound destinations.
- No root open-source licence is asserted here. Vendored third-party notices remain in
  place; review them separately before redistribution.

All patient names, account IDs, staff PINs and clinical activity are synthetic fixtures.
The software has not been certified for clinical, security, privacy, accessibility or
production use.
