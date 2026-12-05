# Alderbrook Blood Centre (CareRelay demo site)

A fictional regional blood centre. The page shows the live stock board, checks what a
recipient's blood group can safely receive, and lets registered hospital staff reserve
units. An assistant built with the Open Agentic Web runtime runs in the visitor's browser
on the visitor's own LLM key. Everything here is made up and nothing is medical advice.

This site is fully independent: everything it needs is in this folder, and it is deployed
as its own Vercel project.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22, see the root README):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/bloodbank --port 8080
```

Open http://127.0.0.1:8080/, then under **Ask the Alderbrook Blood Centre** open
**⚙ AI model settings** and paste a key (an Otari key fills in the rest). Try the sample
queries in `agent-manifest.json`.

## Network and actions

Network URL: `<site origin>/alderbrook_blood_centre`, one agent, `blood_centre_assistant`.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_centre_state` | read | `CentrePage.getState`: stock by group and component with levels, version, hospitals, dispatch times, the centre's facts |
| `check_availability` | read | `CentrePage.checkAvailability`: same group first, then compatible groups, with dispatch time. Changes nothing |
| `reserve_units` | irreversible | `CentrePage.reserveUnits`: registered hospital + request reference (never a patient name), refuses stale `expectedVersion`. Confirmed in `site.js`'s dialog |

Other agent sites (such as the CareRelay hub or hospital) can call the network. Its bridge
(`bridge/bridge-actions.js`) shares the two reads with every origin (`"*"`), because the
stock board is public. Reservations stay on this site's own page.

## Data

All stock and reservation reads and writes go through `js/stock-store.js`, whose methods
are async:

- `LiveStockStore` (in a browser): the centre's own server at the same-origin path
  `/bloodbank/api/`, which Vercel forwards to the server (see Backend). The page and the
  bridge frame both use it, so partner sites see the live stock.
- `StockStore`: the seed stock in memory (and this browser's storage on the page). It is
  the fallback when the server cannot be reached: the page then shows "Live data
  unavailable, showing demo data", and `get_centre_state` / `check_availability` report
  `dataSource` as demo data. The Node tests use it directly.

## Backend (`server/`)

The centre's own API and its own Postgres database. Nothing in it is shared with any other
CareRelay site.

| Endpoint | Does |
| --- | --- |
| `GET /bloodbank/api/health` | 200 when the database answers, else 503 |
| `GET /bloodbank/api/state` | Public facts, `stock` by component and group, `board` rows with levels, `version`. No reservations |
| `POST /bloodbank/api/check` | Availability with the page's rules (`js/blood-rules.js`). Changes nothing |
| `POST /bloodbank/api/reservations` | Same checks as `reserve_units`, including `expectedVersion` and a request reference with a digit (never a name), then the stock change in one transaction. 201 with a code; 409 for changed stock; 422 for other refusals |
| `POST /bloodbank/api/staff/reset-demo` | Header `X-Staff-Code` must equal env `STAFF_CODE` (503 when unset, 401 when wrong). Re-seeds the stock, deletes every reservation and sets the stock version to 0, in one transaction |

- The server imports the same `js/blood-data.js`, `js/blood-rules.js` and
  `js/centre-page.js` as the page, so both apply one set of rules. The Docker build
  context is `sites/bloodbank` for that reason.
- Tables: `stock` (component, blood_group, units), `stock_version` (one row), and
  `reservations` (code, hospital_id, request_ref, recipient_group, unit_group, component,
  units, urgency, created_at). Created and seeded on start, idempotently.
- Safety: JSON bodies up to 8 KB, unknown or mistyped fields refused, rate limits per client
  (120 requests and 10 reservations a minute) and overall (60 reservations a minute), CORS
  only for `https://bloodbank.care.example.invalid`, no error details in answers, JSON logs.
- `docker-compose.yml`: `api` (built from `server/Dockerfile`, port 8080, not published)
  and `db` (`postgres:16-alpine`, volume `bloodbank-db`, on the internal network
  `bloodbank-internal` only). Set `DB_PASSWORD` and `STAFF_CODE` (the page's demo code is `an operator-supplied code (browser fixtures are separate)`) in the deployment's environment.
- Public address: `https://api.care.example.invalid/bloodbank/api/...`; `vercel.json`
  rewrites `/bloodbank/api/*` there, so the browser only talks to this site.

```shell
cd sites/bloodbank/server && npm ci && npm test   # API tests on an in-memory repository
```

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/bloodbank/alderbrook_blood_centre.hocon --manifest sites/bloodbank/agent-manifest.json --check
node --test "sites/bloodbank/tests/*.test.mjs"
```

Never edit `runtime/`, `alderbrook_blood_centre.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand: change the `.hocon` or
the manifest and rebuild.

## Hosting

`vercel.json` sends `Access-Control-Allow-Origin: *` on the public agent files and the CSP
on `runtime/sandbox-worker.js`, and nothing blocks framing of `bridge/`.

## Limits

- Static runtime: `read` actions run without a dialog; only the reservation asks first.
- The LLM provider must allow browser (CORS) calls. The network file is public.
- Without the server (or while it is down), stock changes live only in the browser that
  made them.
- Reservations are not authenticated: anyone can reserve for a listed hospital, within the
  rate limits. Fine for the demo; a real centre would sign hospital staff in.

