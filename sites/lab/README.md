# Clearpath Diagnostics (CareRelay demo site)

A fictional laboratory and imaging centre in Alderbrook: blood and urine tests, chest X-ray
and knee MRI. The page shows the test catalogue with preparation guidance, finds free
slots at three sites or as home collection, explains how results reach patients (only
through their CareRelay hub, with CareID), and has a staff view for incoming orders,
collections, result entry and the claims log. An assistant built with the Open Agentic
Web runtime runs in the visitor's browser on the visitor's own LLM key. Everything is
made up and nothing is medical advice.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22, see the root README):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/lab --port 8080
```

Without the server the page says "Live data unavailable, showing demo data" (every slot
free, staff view off).

## Network and actions

Network URL: `https://lab.care.example.invalid/clearpath_diagnostics`, one agent,
`lab_assistant`. Every action only reads; booking happens in the patient's hub.

v2 reads (CareRelay v2, `js/lab-v2.js`, visits at Clearpath Central): `find_tests` (tests by
everyday words: code, price, prep, turnaround hours), `earliest_slots`, `slots_on_date`,
`check_slot` (a date and time free? else the nearest times). All four are shared with `"*"`
through the bridge too. The page's **Visit times** section shows them as date/time chips
with an "Other date" picker (`js/visit-finder.js`).

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_lab_state` | read | `LabPage.getState`: today and the bookable range, tests, sites with hours, home-collection areas and windows, how orders/results/claims work, links |
| `get_test_info` | read | `LabPage.getTestInfo` → `LabRules.testInfo`: preparation, fasting, turnaround, price, home collection and fee, referral, insurer pre-approval, claimable, where |

The bridge (`bridge/bridge-actions.js`) shares all three with `"*"`: they are public.
Patients' orders, bookings and results never reach an agent.

## Linked sites

- `https://insurer.care.example.invalid/meridian_health_mutual` (Meridian Health Mutual):
  is a test covered, does it need pre-approval. Not live when this was built.
- `https://registry.care.example.invalid/alderbrook_care_registry` (Alderbrook Care
  Registry): is an organisation a verified provider.

Each call shows a consent card first (label, host, first 140 characters of the request);
**Always allow** skips the card for that host until reload. Requests carry a test code
and plan name, never names, patient IDs or codes (the assistant is told so; the runtime
does not filter it). The partner's network runs in this browser on the visitor's key, with
only the reads its own bridge shares; a call costs more than the card's token estimate.

## Backend (`server/`)

Own Node 22 API (`pg` only) and own Postgres. Under `/lab/api/`:

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET health` | public | 200 when the database answers |
| `GET state` | public | facts, dates, catalogue, sites, hours, areas |
| `GET slots?test=&date=&home=0\|1&site=&area=` | public | free slots, booked places left out |
| `POST orders/inbox` | signed | the clinic's `carerelay.lab-order` (see `sites/clinic/README.md`): sender in `X-CareRelay-Provider` must be a `verified` `clinic` or `hospital` in the registry's provider list, `X-CareRelay-Signature` an ES256 JWS by its key over the exact body. `orderCode` is the idempotency key: 201 new, 200 `duplicate`, 409 other content. Unknown fields 400, unknown tests 422 |
| `GET my/orders` | CareID `records:read` | own and dependants' orders, each test's status (ordered/booked/collected/resulted) and bookings |
| `GET my/reports` | CareID `records:read` | released reports: values, units, reference ranges, H/L flags, plain-language summary ending "discuss your results with your doctor" |
| `POST bookings` `{orderCode, slotId, tests?}` | CareID `appointments:write` | book a slot (from `slots`) for an order's open tests; fasting, home and service rules; capacity checked under a lock. `claims:submit` in the token records claim consent |
| `GET staff/overview` | staff | orders, bookings, claims log |
| `POST bookings/:id/collected` | staff | sample taken / scan done |
| `POST orders/:code/walk-in` | staff | walk-in at Central: collect the order's open blood tests now |
| `POST staff/reset-demo` | staff | re-seed this site's orders, bookings, reports and claims log in one transaction (removes later arrivals such as WS-LAB-3Q8M) |
| `POST orders/:code/result` `{testCode, values}` | staff | release a v1 report; the claims log records `not_sent` with why: the lab **never** claims from the insurer (docs/care-v2.md rule 4), bills go to the patient's claim basket from the v2 desk |

- CareID: ES256 against the registry JWKS (10 min cache), `iss`, `aud` `carerelay`, `exp`,
  scope; guardians from the token's `guardian_of` and the lab's register (CR-1003 → CR-1004).
- Staff: `X-Staff-Code` = env `STAFF_CODE` (constant time, 10 wrong a minute then 429,
  unset → 503). Demo value `an operator-supplied code (browser fixtures are separate)`, shown on the page.
- Outbox (copied from the hospital): first send at once (answer waits ≤ 6 s), then every
  30 s with backoff 1, 2, 4 … 30 min, `failed` after 10 tries; the same body each time.
  Without `PROVIDER_PRIVATE_JWK` claims stay `queued`.
- Tables: `tests`, `collection_sites`, `home_areas` (written from `js/lab-data.js` on every
  start), `orders`, `bookings`, `reports`, `claims`. Seed: CR-1001 released LAB-CBC report
  (order WS-LAB-2M7D), CR-1003 HbA1c report (46 mmol/mol, H), CR-1002 MRI order from the
  hospital with its pre-approval note. The clinic's live order WS-LAB-3Q8M (LAB-LIPID for
  CR-1001) arrives through the inbox.
- Safety: 8 KB bodies, rate limits (120 requests and 20 writes a minute per client, 60
  inbox messages a minute), CORS only for `https://lab.care.example.invalid` and
  `https://hub.care.example.invalid`, no error details, JSON logs without patient data.
- `docker-compose.yml`: `api` + `db` (`postgres:16-alpine`); internal network
  `lab-internal`, subnet `172.31.9.0/24`, pg_hba accepts TCP only from it, api reaches the
  db as `lab-db` (an alias only on that network).

### v2: visits, doctor-booked consent, reports with files, invoices to the basket

`src/v2-service.js` (rules), `src/v2-tables.js` (idempotent `CREATE TABLE IF NOT EXISTS` /
`ADD COLUMN IF NOT EXISTS`, safe on the live DB), `src/v2-seed.js` (demo seed, also restored
by `reset-demo`). Tables: `lab_info`, `tests.turnaround_hours`, `slots` (30-minute visits at
Clearpath Central, three weeks kept ahead, about one in four seeded as taken), `lab_bookings`
(the spec's `bookings`; v1 `bookings` stays for order-based site/home bookings), `lab_reports`
(versioned, `(code, version)`, results jsonb with ranges and H/L flags, file `bytea` +
`mime` + `sha256`), `invoices`, `outbound_messages` (the signed outbox). v1 `orders` is the
spec's `orders_in`.

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET info`, `GET tests?q=` | public | lab info (address, lat/lon, hours), catalogue / tests by words |
| `GET slots/earliest?test=&count=`, `slots/day?date=&test=`, `slots/check?date=&time=&test=` | public | free visits; fasting tests only by 10:30 |
| `POST me/bookings {slotId, tests, orderCode?, patientId?, note?}` | CareID `appointments:write` | book → `{booking (CPB-…), needs: [medicine, allergy, condition], prep, share {granteeKey: lab, purpose, appointmentRef}}`; the hub creates the grant and PATCHes its code |
| `PATCH me/bookings/:code {grantCode}` | CareID | links the grant; an `awaiting_patient` (doctor-booked) visit becomes `booked` |
| `POST me/bookings/:code/cancel`, `GET me/bookings` | CareID | own or dependant's bookings |
| `GET me/reports`, `GET me/reports/:code/file?version=` | CareID `records:read` | report versions (no bytes) / one file, base64 |
| `POST bookings/inbox` | signed (verified clinic or hospital) | `lab.booking {bookingCode?, orderCode, provider, providerName, patientId, tests, clinicalNote?, orderedBy?, preferredDate?, sentAt}` → the earliest suitable slot from tomorrow is held, booking `awaiting_patient`, signed `grant.request` (appointmentRef = booking code, "… booked Clearpath for you … Share data?") to the registry; idempotent per sender + orderCode |
| `GET staff/desk?date=` | staff | the day's visits, consent status, report versions, last outbox messages |
| `GET staff/bookings/:code` | staff | booking, `shared` (signed `GET registry grants/:code/data`; items only when the patient approved), report versions, invoice, analytes |
| `POST staff/bookings/:code/report {results: {test: {analyte: value}}, note?, file?: {name?, mime, dataBase64}}` | staff, 8 MB body | PDF/PNG/JPEG ≤ 5 MB (magic bytes checked; none → a PDF is written). New version (a correction = version n+1, same code). Messages: `record.push` `lab_report` with the file, `notify` "Clearpath released (corrected) your <test> report"; first release also the invoice: `record.push` `invoice` (PDF) + one `basket.add` per test. Booking → `done` |
| `GET staff/reports/:code/file?version=` | staff | the file |

Seed: CR-1001's released CBC (visit 19 Nov, booking `CPB-2M7D4Q`, report `CPR-4F8K2N` v1 with a
generated PDF, invoice `CPD-INV-2Q7D` €18, the bill already in CR-1001's basket at the registry)
and two visits today (CR-1002 lipid, CR-1003 HbA1c + vitamin D) for the desk. The page's staff
view has the **Visit desk** (`js/lab-desk.js`).

Env: `DB_PASSWORD` (required), `PROVIDER_PRIVATE_JWK` (signs the registry messages and the
grant reads; without it they stay queued and shared data is "unavailable"), `STAFF_CODE`;
optional `ALLOWED_ORIGINS`, `CARERELAY_API_HOST`, `REGISTRY_JWKS_URL`, `REGISTRY_PROVIDERS_URL`.
`INSURER_INBOX_URL` is no longer used.

```shell
cd sites/lab/server && npm ci && npm test   # API tests on an in-memory repository
```

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/lab/clearpath_diagnostics.hocon --manifest sites/lab/agent-manifest.json --check
node --test "sites/lab/tests/*.test.mjs"
```

Never edit `runtime/`, `clearpath_diagnostics.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand.

## Limits

- Static runtime: the LLM provider must allow CORS; the network file is public.
- The staff code is a shared demo code shown on the page.
- The outbox runs in one API process (no cross-process lock).
- v1 order bookings (sites/home) and v2 visit slots are separate; the hub's existing lab
  step still uses v1, `book_slot` with provider `lab` uses v2.

