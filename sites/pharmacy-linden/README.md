# Linden Pharmacy (CareRelay demo site)

A fictional small independent pharmacy in Alderbrook, a neighbourhood apothecary. The page
shows every medicine on the shelf with its price and packs free, each stock line with its
**batch number and expiry date** (earliest expiry dispensed first, expired batches never
sold), books the pharmacist for **private counselling** or a **medicine-use review**, and
takes **compounding requests** (oral liquids and creams made on prescription). A staff desk
dispenses prescriptions. An assistant built with the Open Agentic Web runtime runs in the
visitor's browser on the visitor's own LLM key. Everything is made up; nothing here is
medical advice. No real brands: a search for "EpiPen" finds the generic adrenaline
auto-injector.

The site is independent: everything it needs is in this folder (Vercel project
`carerelay-pharmacy-linden`, API on the deployment host).

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/pharmacy-linden --port 8080
```

Open http://127.0.0.1:8080/, then under **Ask Linden Pharmacy** open **⚙ AI model
settings** and paste a key. Without the server the page shows the seed data with the note
"Live data unavailable, showing demo data"; bookings and requests then stay in the browser.

## Network and actions

Network URL: `https://pharmacy-linden.care.example.invalid/linden_pharmacy`, one agent,
`linden_pharmacist`.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_pharmacy_state` | read | `LindenPage.getState`: facts, partners with links, catalogue with packs free and supply notes, batches with expiry state, open slots per service, compounding formulas with price and ready date |
| `find_medicine` | read | `LindenPage.findMedicine`: name or generic (aliases such as "EpiPen"), optional strength/form → matches, other strengths/forms of the same generic in stock, compounding options |
| `book_pharmacist_appointment` | irreversible | `LindenPage.bookAppointment`: service, slot, topic; no personal details; code `LIN-XXXX`. Confirmed in `site.js`'s dialog |
| `request_compounding` | irreversible | `LindenPage.requestCompounding`: formula, quantity, needed-by date, has a prescription; code `LCX-XXXX`, price, ready date. Confirmed in `site.js`'s dialog |

`bridge/bridge-actions.js` shares the two reads with every origin (`"*"`), so the other
pharmacies and the hub can ask "who has X in stock?". Bookings and requests stay on this
page.

## Linked sites (partners)

The assistant may ask, each only after the visitor agrees on a consent card (`allowed_peers`
lists their origins; `peer_policy` stays closed):

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Harbourside Chemist | https://pharmacy-harbour.care.example.invalid/harbourside_chemist | is a medicine (name, strength, form) in stock, price |
| Oakfield 24h Pharmacy | https://pharmacy-oakfield.care.example.invalid/oakfield_24h_pharmacy | same |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

The card shows the partner's name, host and the first 140 characters of the request;
**Always allow** skips the card for that host until the page is reloaded. The assistant is
told never to put names, patient IDs, booking codes or contact details in a request, but
the runtime does not filter it, so the visitor checks the card. The partner's network runs
in this browser on the visitor's key, with only the reads its bridge shares; a call costs
more than the card's token estimate.

## Data

`js/dispensary-store.js`: `LiveDispensaryStore` (in a browser) reads and writes the
pharmacy's server at the same-origin path `/pharmacy-linden/api/` (Vercel rewrites it to
`https://api.care.example.invalid/pharmacy-linden/api/`); `DispensaryStore` is the
seed data in memory and browser storage, the fallback and the store the Node tests use.
Rules in `js/linden-rules.js` (stock from batch lines minus packs held for reserved
prescriptions, search, slots, booking and compounding checks) are shared by the page, the
bridge and the server.

## Backend (`server/`)

Node 22 API (`pg` only) + own Postgres (`docker-compose.yml`, internal network
`172.31.6.0/24`, Postgres accepts TCP only from that subnet, the api reaches it through
the internal-only alias `pharmacy-linden-db`).

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /pharmacy-linden/api/health` | public | 200 when the database answers |
| `GET /pharmacy-linden/api/state` | public | facts, catalogue, batches, open slots, formulas, raw `inventory` |
| `GET /pharmacy-linden/api/medicines?q=&strength=` | public | the `find_medicine` answer |
| `POST /pharmacy-linden/api/counselling/bookings` `{service, slotStart, topic}` | public, rate-limited | 201 with code; 409 slot taken; 400 any other field (no personal data) |
| `POST /pharmacy-linden/api/compounding/requests` `{formulaId, quantity, neededBy, hasPrescription}` | public, rate-limited | 201 with code, price, ready date |
| `POST /pharmacy-linden/api/prescriptions/inbox` | **signed** (clinic or hospital) | the clinic's `carerelay.prescription` message (`sites/clinic/README.md`); sender looked up in `GET /registry/api/providers` (cached 10 min; must be `verified`, type clinic/hospital), `X-CareRelay-Signature` checked against its `publicJwk` over the exact body. 201 new, 200 duplicate (`rxCode` is the idempotency key), 401 bad/unknown/suspended sender, 403 wrong type, 409 code reused, 422 content, 503 registry unreachable |
| `GET /pharmacy-linden/api/me/prescriptions` | CareID `records:read` | own and dependants' (token `guardian_of` + register CR-1003 → CR-1004) prescriptions here: status, medicines, collection, claim status |
| `POST /pharmacy-linden/api/reservations` `{rxCode, mode: "collect"}` | CareID `prescriptions:send` | click and collect: holds the packs, gives a ready-from time; `delivery` → 422 (Linden does not deliver). A token with `claims:submit` records claim consent |
| `POST /pharmacy-linden/api/prescriptions/:code/dispense` | staff `X-Staff-Code` | takes packs earliest-expiry first, records batches, and for a patient with a plan and claim consent stores and sends a signed claim |
| `GET /pharmacy-linden/api/staff/overview` | staff | prescriptions and the claims log |
| `POST /pharmacy-linden/api/staff/reset-demo` | staff | re-seed stock and batches, prescriptions inbox and reservations; clear bookings, compounding requests and the claims outbox (one transaction) |

- **Claims**: none. Linden never sends a claim to the insurer (docs/care-v2.md rule 4). Dispensing sends the invoice as a copy to the registry (`record.push`, one `basket.add` per medicine line with the €4.50 fee, and a `notify`); the patient chooses what to send. The outbox refuses any message of kind `claim` or addressed to `/insurer/` (`failed`).
- **Prescription quantity** is in dispensing units (tablets, capsules, inhalers, pens, ml);
  packs = quantity ÷ units per pack, rounded up.
- **Env**: `DB_PASSWORD`, `PROVIDER_PRIVATE_JWK`, `STAFF_CODE` (demo value
  `an operator-supplied code (browser fixtures are separate)`, shown on the page's staff desk), optional `ALLOWED_ORIGINS`,
  `CARERELAY_API_HOST`, `INSURER_INBOX_URL`, `REGISTRY_JWKS_URL`, `REGISTRY_PROVIDERS_URL`.
- **Tables**: `products`, `stock_lines` (batch, expiry, packs), `inventory_version`,
  `patients` (plan, member number, claim consent), `prescriptions` + `prescription_items`,
  `dispensed_batches`, `bookings` (one per slot), `compounding_requests`, `claims`.
  Seeded once: two prescriptions for CR-1003 and CR-1004.
- 8 KB body limit, JSON only, 120 requests/min per client, 20 writes/min, 10 wrong staff
  codes/min, CORS for this site and `https://hub.care.example.invalid`, no error details
  in answers, JSON logs without patient data.

## Tests

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/pharmacy-linden/linden_pharmacy.hocon --manifest sites/pharmacy-linden/agent-manifest.json --check
node --test "sites/pharmacy-linden/tests/*.test.mjs"
cd sites/pharmacy-linden/server && npm ci && npm test
```

`tests/site_harness.mjs` holds the template checks; `agentified.test.mjs` runs them with the
booking, `compounding.test.mjs` with the compounding request (each file has its own page).

## Files

`index.html`, `styles.css`, `favicon.svg`, `js/` (page, rules, data, clock, store,
schemas), `site-actions.js`, `site.js`, `bridge/`, `linden_pharmacy.hocon` (source of
`linden_pharmacy.network.json`), `agent-manifest.json`, `links.json`, `agent-mcp.json`,
`.well-known/`, `runtime/` (unchanged copy), `tests/`, `server/`, `vercel.json`,
`.vercelignore`.

