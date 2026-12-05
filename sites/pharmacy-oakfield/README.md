# Oakfield 24h Pharmacy (CareRelay demo site)

A fictional pharmacy beside Alderbrook General Hospital, **open 24/7**, with a **night
window** (22:00 to 07:00: door closed, served through the hatch). Its night-shift,
high-contrast page shows the **night board** (every formulary line with packs on hand and
reorder level), the public **shortage register** (medicine, since, expected restock,
suggested alternatives), the **emergency supply rules** (what the pharmacist may supply
without a prescription, how much, on which conditions; antibiotics never), and the
**urgent courier to hospital wards** (stat / urgent / scheduled, on the ward's reference
only). A staff desk dispenses prescriptions. An assistant built with the Open Agentic Web
runtime runs in the visitor's browser on the visitor's own LLM key. Everything is made up
and simplified; nothing is medical or legal advice. No real brands ("EpiPen" finds the
generic adrenaline auto-injector).

Oakfield is the only Alderbrook pharmacy with amoxicillin 250 mg/5 ml oral suspension
(2 bottles, national shortage) and has no atorvastatin 20 mg (delivery delayed) and no
adrenaline auto-injectors.

The site is independent: everything it needs is in this folder (Vercel project
`carerelay-pharmacy-oakfield`, API on the deployment host).

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/pharmacy-oakfield --port 8080
```

## Network and actions

Network URL: `https://pharmacy-oakfield.care.example.invalid/oakfield_24h_pharmacy`, one
agent, `oakfield_pharmacist`.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_pharmacy_state` | read | `OakfieldPage.getState`: open now / night window, facts, partners with links, 23 formulary lines with packs, level and shortage, the shortage register, emergency supply conditions, wards, courier speeds, stock version |
| `find_medicine` | read | `OakfieldPage.findMedicine`: matches, same medicine in other strengths/forms on hand, shortage register entries, emergency supply rule |
| `check_emergency_supply` | read | `OakfieldPage.checkEmergencySupply`: allowed or not, most it can supply, conditions, what is on hand, day counter or night hatch |
| `request_ward_courier` | irreversible | `OakfieldPage.requestCourier`: ward, ward reference (never a name), line, packs (≤ 5), speed, `expectedVersion`; code `OAK-C-XXXX`; the packs leave the shelf. Confirmed in `site.js`'s dialog |

`bridge/bridge-actions.js` shares the three reads with every origin (`"*"`). The courier
stays on this page.

## Linked sites (partners)

After the visitor agrees on a consent card (origins in `allowed_peers`, policy closed):

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Linden Pharmacy | https://pharmacy-linden.care.example.invalid/linden_pharmacy | is a medicine in stock, price (Linden also compounds liquids) |
| Harbourside Chemist | https://pharmacy-harbour.care.example.invalid/harbourside_chemist | same |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

The card shows the partner's name, host and the first 140 characters of the request;
**Always allow** skips it for that host until reload. Requests must not carry names,
patient IDs, codes or contact details (the agent is told; the runtime does not filter).
The partner runs in this browser on the visitor's key with only the reads its bridge
shares; a call costs more than the card's estimate.

## Data

`js/night-store.js`: `LiveNightStore` (browser) uses `/pharmacy-oakfield/api/` (Vercel
rewrite to `https://api.care.example.invalid/pharmacy-oakfield/api/`); `NightStore` is the
seed fallback and the tests' store. `js/oakfield-rules.js` is shared by page, bridge and
server.

## Backend (`server/`)

Node 22 API (`pg` only) + own Postgres (`docker-compose.yml`, internal network
`172.31.8.0/24`, Postgres accepts TCP only from it, api reaches it via the internal-only
alias `pharmacy-oakfield-db`).

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /pharmacy-oakfield/api/health` | public | 200 when the database answers |
| `GET /pharmacy-oakfield/api/state` | public | open status, formulary, shortage register, raw `stock` (onHand, held, version) |
| `GET /pharmacy-oakfield/api/medicines?q=&strength=` | public | the `find_medicine` answer |
| `GET /pharmacy-oakfield/api/emergency-supply?medicine=` | public | the emergency supply rule |
| `POST /pharmacy-oakfield/api/couriers` `{wardId, wardReference, code, packs, urgency, expectedVersion}` | public, rate-limited | ward courier; 201 with code and promise; 409 stale version or not enough on hand; 422 rules; 400 extra fields |
| `POST /pharmacy-oakfield/api/prescriptions/inbox` | **signed** (clinic or hospital) | the clinic's `carerelay.prescription` (and the same shape from the hospital); registry `providers` (verified, type) + ES256 over the exact body; 201 / 200 duplicate / 401 / 403 / 409 / 422 / 503 |
| `GET /pharmacy-oakfield/api/me/prescriptions` | CareID `records:read` | own and dependants' prescriptions, status, collection, claim |
| `POST /pharmacy-oakfield/api/reservations` `{rxCode, mode: "collect"}` | CareID `prescriptions:send` | collect at any hour (ready in 30 min, at the night hatch at night); holds the packs; `delivery` → 422; `claims:submit` records consent |
| `POST /pharmacy-oakfield/api/prescriptions/:code/dispense` | staff `X-Staff-Code` | takes the packs, stores and sends the signed claim |
| `GET /pharmacy-oakfield/api/staff/overview` | staff | prescriptions and the claims log |
| `POST /pharmacy-oakfield/api/staff/reset-demo` | staff | re-seeds stock (incl. the 2 amoxicillin suspension bottles) and the prescriptions inbox; clears reservations, couriers and claims, in one transaction |

- **Claims**: hospital format `carerelay.claim`, `claimCode` `OAK-CL-…`, `provider`
  `pharmacy-oakfield`, one `RX-DISPENSE` line per medicine (`feeCents` 450 +
  `medicineCents`), signed with `PROVIDER_PRIVATE_JWK` (`kid`
  `provider-pharmacy-oakfield-2026-11`); outbox as the other pharmacies (immediate try,
  30 s rounds, backoff 1 … 30 min, `failed` after 10).
- **Env**: `DB_PASSWORD`, `PROVIDER_PRIVATE_JWK`, `STAFF_CODE` (demo `an operator-supplied code (browser fixtures are separate)`),
  optional `ALLOWED_ORIGINS`, `CARERELAY_API_HOST`, `INSURER_INBOX_URL`, `REGISTRY_JWKS_URL`,
  `REGISTRY_PROVIDERS_URL`.
- **Tables**: `on_hand`, `stock_version`, `couriers`, `patients`, `prescriptions` +
  `prescription_items`, `claims`. Seed: CR-1003 insulin glargine (clinic) and CR-1004
  amoxicillin suspension (hospital).
- 8 KB bodies, JSON only, 120 req/min per client, 20 writes/min, 10 wrong staff codes/min,
  CORS for this site and the hub, no error details, JSON logs without patient data.

## Tests

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/pharmacy-oakfield/oakfield_24h_pharmacy.hocon --manifest sites/pharmacy-oakfield/agent-manifest.json --check
node --test "sites/pharmacy-oakfield/tests/*.test.mjs"
cd sites/pharmacy-oakfield/server && npm ci && npm test
```


