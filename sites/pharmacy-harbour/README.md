# Harbourside Chemist (CareRelay demo site)

A fictional larger pharmacy shop on Alderbrook's harbour front, in a bright modern retail
look. The page shows a **bigger catalogue by aisle** (prescription medicines and
over-the-counter products, by SKU, with the active ingredient that groups generic
equivalents), a **click and collect basket** for over-the-counter products to collect at
the counter or from a **24-hour locker** (with a PIN), the **home delivery zones and
windows** for prescriptions, and **opening hours including Saturday**. A staff desk dispenses
prescriptions. An assistant built with the Open Agentic Web runtime runs in the visitor's
browser on the visitor's own LLM key. Everything is made up; nothing is medical advice. No
real brands: "Harbour" is the shop's own label, and "EpiPen" finds the generic adrenaline
auto-injector.

The site is independent: everything it needs is in this folder (Vercel project
`carerelay-pharmacy-harbour`, API on the deployment host).

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/pharmacy-harbour --port 8080
```

Open http://127.0.0.1:8080/ and add a key under **Ask Harbourside Chemist → ⚙ AI model
settings**. Without the server the page shows seed data with "Live data unavailable,
showing demo data"; orders then stay in the browser.

## Network and actions

Network URL: `https://pharmacy-harbour.care.example.invalid/harbourside_chemist`, one
agent, `harbourside_pharmacist`.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_pharmacy_state` | read | `HarbourPage.getState`: facts, hours, partners with links, 34 products with category, ingredient, price, packs, supply notes; lockers with free boxes and ready time; delivery zones and fees; open delivery windows; this tab's basket (with `version`) and latest order |
| `find_medicine` | read | `HarbourPage.findMedicine`: product, ingredient (aliases such as "EpiPen") or aisle name, optional strength/form → matches and generic equivalents in stock |
| `add_to_basket` | write | `HarbourPage.addToBasket`: over-the-counter SKU and packs (max 4 per product, 8 lines) |
| `remove_from_basket` | write | `HarbourPage.removeFromBasket` |
| `place_order` | irreversible | `HarbourPage.placeOrder`: counter or locker, `expectedBasketVersion`; order code `HSC-XXXXXX`, locker PIN, total, ready time. Confirmed in `site.js`'s dialog |

`bridge/bridge-actions.js` shares the two reads with every origin (`"*"`). The basket and
orders stay on this page.

## Linked sites (partners)

After the visitor agrees on a consent card (origins in `allowed_peers`, policy closed):

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Linden Pharmacy | https://pharmacy-linden.care.example.invalid/linden_pharmacy | is a medicine in stock, price |
| Oakfield 24h Pharmacy | https://pharmacy-oakfield.care.example.invalid/oakfield_24h_pharmacy | same |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

The card shows the partner's name, host and the first 140 characters of the request;
**Always allow** skips it for that host until reload. Requests must not carry names,
patient IDs, codes or contact details (told to the agent; the runtime does not filter, so
the visitor checks the card). The partner's network runs in this browser on the visitor's
key with only the reads its bridge shares; a call costs more than the card's estimate.

## Data

`js/shop-store.js`: `LiveShopStore` (browser) uses the same-origin `/pharmacy-harbour/api/`
(Vercel rewrite to `https://api.care.example.invalid/pharmacy-harbour/api/`); `ShopStore`
is the seed fallback and the tests' store. `js/harbour-rules.js` (search, basket and order
checks, locker times, delivery windows) is shared by page, bridge and server.

## Backend (`server/`)

Node 22 API (`pg` only) + own Postgres (`docker-compose.yml`, internal network
`172.31.7.0/24`, Postgres accepts TCP only from it, api reaches it via the internal-only
alias `pharmacy-harbour-db`).

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /pharmacy-harbour/api/health` | public | 200 when the database answers |
| `GET /pharmacy-harbour/api/state` | public | facts, catalogue, lockers, zones, open windows, raw `shop` (stock, held packs, lockers in use, windows booked) |
| `GET /pharmacy-harbour/api/medicines?q=&strength=` | public | the `find_medicine` answer |
| `POST /pharmacy-harbour/api/orders` `{items: [{sku, packs}], collection: "store"\|"locker", lockerId?}` | public, rate-limited | over-the-counter click and collect; 201 with code, PIN, total, ready time; prescription-only SKUs refused; no personal fields accepted |
| `POST /pharmacy-harbour/api/prescriptions/inbox` | **signed** (clinic or hospital) | the clinic's `carerelay.prescription`, verified as Linden's: registry `providers` (verified, type) + ES256 over the exact body; 201 / 200 duplicate / 401 / 403 / 409 / 422 / 503 |
| `GET /pharmacy-harbour/api/me/prescriptions` | CareID `records:read` | own and dependants' prescriptions, status, collection, claim |
| `POST /pharmacy-harbour/api/reservations` `{rxCode, mode: "collect"\|"locker"\|"delivery", lockerId?, zone?, slotId?, addressLine?}` | CareID `prescriptions:send` | counter, locker (PIN) or home delivery (zone fee, window capacity, address kept private); holds the packs; `claims:submit` records claim consent |
| `POST /pharmacy-harbour/api/prescriptions/:code/dispense` | staff `X-Staff-Code` | takes the packs, stores and sends the signed claim |
| `GET /pharmacy-harbour/api/staff/overview` | staff | prescriptions and the claims log |
| `POST /pharmacy-harbour/api/staff/orders/:code/collect` | staff | marks a click and collect order collected: its packs leave the shelf, its locker box frees; 404 unknown, 409 already collected |
| `POST /pharmacy-harbour/api/staff/reset-demo` | staff | re-seed stock and the prescriptions inbox; clear orders (locker boxes), reservations (delivery places) and the claims outbox (one transaction) |

- **Claims**: hospital format `carerelay.claim`, `claimCode` `HSC-CL-…`, `provider`
  `pharmacy-harbour`, one `RX-DISPENSE` line per medicine (`feeCents` 450 + `medicineCents`),
  signed with `PROVIDER_PRIVATE_JWK` (`kid` `provider-pharmacy-harbour-2026-11`). Outbox:
  sent at once (staff answer waits ≤ 6 s), else retried every 30 s with backoff 1 … 30
  min, `failed` after 10 tries.
- **Env**: `DB_PASSWORD`, `PROVIDER_PRIVATE_JWK`, `STAFF_CODE` (demo `an operator-supplied code (browser fixtures are separate)`),
  optional `ALLOWED_ORIGINS`, `CARERELAY_API_HOST`, `INSURER_INBOX_URL`, `REGISTRY_JWKS_URL`,
  `REGISTRY_PROVIDERS_URL`.
- **Tables**: `stock`, `shop_version`, `orders` + `order_items`, `patients`,
  `prescriptions` (+ `collection` jsonb) + `prescription_items`, `claims`. Seed: two
  prescriptions (CR-1002 adrenaline 0.3 mg auto-injector, CR-1001 metformin).
- Orders hold their packs and locker box until collected; marking an order collected is
  not built yet (demo).
- 8 KB bodies, JSON only, 120 req/min per client, 20 writes/min, 10 wrong staff codes/min,
  CORS for this site and the hub, no error details, JSON logs without patient data.

## Tests

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/pharmacy-harbour/harbourside_chemist.hocon --manifest sites/pharmacy-harbour/agent-manifest.json --check
node --test "sites/pharmacy-harbour/tests/*.test.mjs"
cd sites/pharmacy-harbour/server && npm ci && npm test
```


